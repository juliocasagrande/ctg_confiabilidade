import { getJson } from './api.js';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import { openMppSchedulerModal } from './mpp-scheduler-modal.js';
import {
  CAMPOS,
  mesDe,
  moverMes,
  horasMes,
  projetar,
  construirEdicoesPlano,
  calcularMargemHoras,
  ratearManutencaoSimulada
} from './fid-engine.mjs';

const CEG_JUPIA = 'UHE.PH.SP.001282-3.01';
const RESET_Y_ICON_PATH = 'path://M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';

const state = {
  dados: null,
  polo: '',
  ceg: null,
  horizonte: 24,
  maxHorizonte: 120,
  maxPlanYear: null,
  idRefPct: null,
  incluirPlano: true,
  aplicarExpurgos: true,
  metricaSim: 'id',
  mesEdicao: null,
  edicoesManuais: {},
  eventosSimulados: [],
  mppExclusoes: [],
  editingEventUid: null,
  cenarioAtivo: null,
  cenariosCount: 0,
  canSaveScenario: false,
  canCommitProduction: false,
  chartFid: null,
  lastProjection: null
};

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');
const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');
const fmtMes = (ym) => {
  if (!ym) return '—';
  const [y, m] = mesDe(ym).split('-');
  return `${m}/${y}`;
};
const fmtDia = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

async function sendJson(url, method, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}`);
  return data;
}

const bulkState = {
  ceg: null,
  tipoFiltro: '',
  draftsByCeg: new Map(),
  touchedCegs: new Set()
};

function getUsinaByCeg(codCeg) {
  return state.dados?.usinas?.find((u) => u.cod_ceg === codCeg) || null;
}

function getUgsForPlant(codCeg) {
  return (state.dados?.ugs || []).filter((g) => g.cod_ceg === codCeg).sort((a, b) => a.ug - b.ug);
}

function getSelectedUsina() {
  return getUsinaByCeg(state.ceg);
}

function getSelectedUgs() {
  return getUgsForPlant(state.ceg);
}

function showBanner(text, isError = false) {
  const el = document.querySelector('#sim-banner');
  if (!text) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.style.borderColor = isError ? 'rgba(235, 87, 87, 0.55)' : 'rgba(245, 151, 33, 0.45)';
}

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function palette() {
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  const dark = isDarkTheme();
  return {
    dark,
    text: dark ? (c('on-surface-variant') || '#b6c6d6') : '#5a7184',
    legendText: dark ? (c('on-surface') || '#dce7f2') : '#3c566b',
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : '#e2e9f0',
    axisLine: dark ? 'rgba(148, 173, 198, 0.35)' : '#8da0b2',
    bg: dark ? (c('surface-container-low') || '#181c20') : '#ffffff',
    exportBg: dark ? (c('surface-container-lowest') || '#0b0f12') : '#ffffff',
    tooltipBorder: dark ? (c('outline-variant') || '#42474e') : '#dde6ee',
    tooltipText: dark ? (c('on-surface') || '#e0e3e6') : '#162e42',
    green: dark ? '#2fd180' : '#00a859',
    blue: dark ? '#3eb4e4' : '#0066b3',
    amber: dark ? '#f59721' : '#e07a16',
    red: dark ? '#f0645a' : '#c9372c',
    navy: dark ? '#a7c8eb' : '#06243d',
    zoomFiller: dark ? 'rgba(62, 180, 228, 0.22)' : 'rgba(167, 197, 232, 0.35)',
    zoomBorder: dark ? 'rgba(148, 173, 198, 0.35)' : '#cbd8e6',
    zoomBg: dark ? 'rgba(255, 255, 255, 0.04)' : '#f4f7fb'
  };
}

function arredondarEscalaY(valor, span) {
  if (!Number.isFinite(valor)) return valor;
  const mag = Math.abs(span || 1);
  const casas = mag >= 100 ? 0 : mag >= 10 ? 1 : mag >= 1 ? 2 : mag >= 0.1 ? 3 : 4;
  return Number(valor.toFixed(casas));
}

function limitesEixoYComRef(refVal, margem, casas = 2, teto = null) {
  return {
    min: (v) => {
      const refMin = refVal - margem;
      const base = Number.isFinite(v.min) ? Math.min(v.min - margem * 0.2, refMin) : refMin;
      return Number(base.toFixed(casas));
    },
    max: (v) => {
      const refMax = refVal + margem;
      let topo = Number.isFinite(v.max) ? Math.max(v.max + margem * 0.2, refMax) : refMax;
      if (teto !== null && topo > teto && (!Number.isFinite(v.max) || v.max <= teto)) {
        topo = teto;
      }
      return Number(topo.toFixed(casas));
    }
  };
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

  function resetarEscalaY() {
    if (!estado.habilitado || !estado.baseYAxis) return;
    const b = estado.baseYAxis;
    const resetCfg = {
      min: b.min !== undefined ? b.min : null,
      max: b.max !== undefined ? b.max : null,
      scale: b.scale !== undefined ? b.scale : false
    };
    origSetOption({ yAxis: estado.isArrayY ? [resetCfg] : resetCfg });
    mostrarPillY('Eixo Y restaurado para automático', false);
  }
  estado.resetar = resetarEscalaY;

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
    resetarEscalaY();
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

function initEnhancedChart(selector) {
  const dom = document.querySelector(selector);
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
            title: 'Restaurar escala Y',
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

function badgeClass(grupo) {
  if (grupo === '7.1.3.1') return 'sim-badge sim-badge-warn';
  if (grupo === '7.1.3.2') return 'sim-badge sim-badge-ok';
  if (grupo === '7.1.3.3') return 'sim-badge sim-badge-info';
  return 'sim-badge sim-badge-neutral';
}

function destBadgeClass(dest) {
  if (!dest) return 'sim-badge sim-badge-neutral';
  if (dest === 'HRD') return 'sim-badge sim-badge-ok';
  if (dest === 'HDCE') return 'sim-badge sim-badge-info';
  if (dest === 'HDP') return 'sim-badge sim-badge-warn';
  if (dest.includes('HDF')) return 'sim-badge sim-badge-danger';
  return 'sim-badge sim-badge-neutral';
}

/** Reconstrói as edições do plano oficial excluindo apenas as MPPs substituídas (mantendo MOD, MPAIE, C. PROG e demais). */
const MPP_ONLY_TYPES = new Set(['MPP0', 'MPP1', 'MPP2']);

function buildFilteredPlanEditions(aplicarExpurgos) {
  const activeRules = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  if (!activeRules.length) {
    return construirEdicoesPlano(state.dados, state.ceg, state.horizonte, { aplicarExpurgos });
  }
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const ugsValidos = new Set(getSelectedUgs().map((g) => Number(g.ug)));
  const edicoes = {};
  const ordemCampos = ['HDF', 'HEDF', 'HDP', 'HEDP', 'HDCE', 'HRD'];

  for (const ev of (state.dados.manutencoes_eventos || [])) {
    if (ev.cod_ceg !== state.ceg || ev.ativa_no_plano === false) continue;
    const ugNum = Number(ev.numero_ug);
    if (!ugsValidos.has(ugNum)) continue;

    const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
    const estagio = String(ev.estagio || '').trim().toLowerCase();
    const isTerminal = estagio === 'executado' || estagio === 'cancelado';
    const evIni = String(ev.data_inicio || '').slice(0, 10);
    const evFim = String(ev.data_fim || evIni).slice(0, 10);

    // Somente MPP0, MPP1 e MPP2 podem ser substituídas; demais manutenções (MOD, MPAIE, C. PROG, etc.) são sempre mantidas.
    const excluded = MPP_ONLY_TYPES.has(tipo) && !isTerminal && activeRules.some((rule) => {
      if (!Array.isArray(rule.tipos) || !rule.tipos.includes(tipo)) return false;
      if (!Array.isArray(rule.ugs) || !rule.ugs.length || !rule.ugs.includes(ugNum)) return false;
      return evIni <= rule.fim && evFim >= rule.inicio;
    });
    if (excluded) continue;

    const rateio = ratearManutencaoSimulada({
      campo_impacto: 'HDP',
      data_inicio: evIni,
      data_fim: evFim,
      retorno_diario: Boolean(ev.retorno_diario),
      horas_brutas: Number(ev.horas_brutas) || undefined,
      expurgada: Boolean((Number(ev.expurgo_horas) || 0) > 0),
      expurgo_horas: Number(ev.expurgo_horas) || 0,
      destino_expurgo: ev.destino_ons === 'HDCE' ? 'HDCE' : 'HRD'
    }, { aplicarExpurgos, mesMin, mesMax });

    for (const m of rateio.meses) {
      const key = `${m.mes}|${ugNum}`;
      const slot = edicoes[key] || {};
      const hp = horasMes(m.mes);
      for (const campo of ordemCampos) {
        const add = Number(m[campo]) || 0;
        if (add <= 0) continue;
        const atualTipo = slot[campo] || 0;
        const outras = CAMPOS.filter((c) => c !== campo).reduce((s, c) => s + (slot[c] || 0), 0);
        const applied = Math.min(Math.max(0, hp - outras), atualTipo + add) - atualTipo;
        if (applied > 0) slot[campo] = Number((atualTipo + applied).toFixed(2));
      }
      edicoes[key] = slot;
    }
  }
  return edicoes;
}

/** Mescla edições do plano oficial, eventos simulados e ajustes manuais por célula (UG/mês). */
function buildMergedEditions() {
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const planEditions = state.incluirPlano
    ? construirEdicoesPlano(state.dados, state.ceg, state.horizonte, {
        aplicarExpurgos: state.aplicarExpurgos
      })
    : {};
  const planEditionsForSim = state.incluirPlano
    ? buildFilteredPlanEditions(state.aplicarExpurgos)
    : {};
  const planEditionsNoExp = state.incluirPlano
    ? construirEdicoesPlano(state.dados, state.ceg, state.horizonte, {
        aplicarExpurgos: false
      })
    : {};

  const merged = JSON.parse(JSON.stringify(planEditionsForSim));
  const simHoursByMonth = {};
  const planHoursByMonth = {};
  const ordemCampos = ['HDF', 'HEDF', 'HDP', 'HEDP', 'HDCE', 'HRD'];

  for (const [k, slot] of Object.entries(planEditions)) {
    const mes = k.split('|')[0];
    planHoursByMonth[mes] = (planHoursByMonth[mes] || 0) + (slot.HDP || 0) + (slot.HEDP || 0);
  }

  for (const ev of state.eventosSimulados) {
    if (ev.cod_ceg && ev.cod_ceg !== state.ceg) continue;
    const rateio = ratearManutencaoSimulada(ev, {
      aplicarExpurgos: state.aplicarExpurgos,
      mesMin,
      mesMax
    });
    const targetUgs = ev.ug === 'ALL'
      ? getSelectedUgs().map((g) => g.ug)
      : [Number(ev.ug)];
    for (const ugNum of targetUgs) {
      for (const m of rateio.meses) {
        const key = `${m.mes}|${ugNum}`;
        const slot = merged[key] || {};
        const hp = horasMes(m.mes);
        for (const campo of ordemCampos) {
          const add = Number(m[campo]) || 0;
          if (add <= 0) continue;
          const atualTipo = slot[campo] || 0;
          const outras = CAMPOS.filter((c) => c !== campo).reduce((s, c) => s + (slot[c] || 0), 0);
          const excesso = atualTipo + add + outras - hp;
          if (excesso > 0 && campo !== 'HRD' && (slot.HRD || 0) > 0) {
            slot.HRD = Number(Math.max(0, slot.HRD - excesso).toFixed(2));
          }
          const outrasPos = CAMPOS.filter((c) => c !== campo).reduce((s, c) => s + (slot[c] || 0), 0);
          const applied = Math.min(Math.max(0, hp - outrasPos), atualTipo + add) - atualTipo;
          if (applied > 0) {
            slot[campo] = Number((atualTipo + applied).toFixed(2));
            if (['HDP', 'HDF', 'HEDP', 'HEDF'].includes(campo)) {
              simHoursByMonth[m.mes] = (simHoursByMonth[m.mes] || 0) + applied;
            }
          }
        }
        merged[key] = slot;
      }
    }
  }

  // Sobrepõe edições manuais do Editor de Horas por UG
  for (const [key, manualSlot] of Object.entries(state.edicoesManuais || {})) {
    const mes = key.split('|')[0];
    if (mes < mesMin || mes > mesMax) continue;
    if (manualSlot === null) {
      delete merged[key];
      continue;
    }
    merged[key] = { ...(merged[key] || {}), ...manualSlot };
  }

  return { planEditions, planEditionsNoExp, merged, planHoursByMonth, simHoursByMonth };
}

function recalculateAndRender() {
  if (!state.dados || !state.ceg) return;
  const usina = getSelectedUsina();
  if (!usina) return;
  const idRef = Number(state.idRefPct) / 100;
  if (!Number.isFinite(idRef) || idRef <= 0 || idRef > 1) return;

  try {
    const { planEditions, planEditionsNoExp, merged, planHoursByMonth, simHoursByMonth } = buildMergedEditions();
    const baselineProj = projetar(state.dados, state.ceg, state.horizonte, {}, idRef);
    const planProj = projetar(state.dados, state.ceg, state.horizonte, planEditions, idRef);
    const planNoExpProj = projetar(state.dados, state.ceg, state.horizonte, planEditionsNoExp, idRef);
    const simProj = projetar(state.dados, state.ceg, state.horizonte, merged, idRef);
    const lastRes = simProj.resultados[simProj.resultados.length - 1];
    const lastNoExp = planNoExpProj.resultados[planNoExpProj.resultados.length - 1];
    const minFidRes = simProj.resultados.reduce(
      (best, cur) => (cur.fid_bruto !== null && (best === null || cur.fid_bruto < best.fid_bruto) ? cur : best),
      null
    );
    const riskMonths = simProj.resultados.filter((r) => r.fid_bruto !== null && r.fid_bruto < 1).length;
    const margem = calcularMargemHoras(state.dados, state.ceg, lastRes.mes, merged, idRef);

    const histAc = (state.dados.acumulado || [])
      .filter((a) => a.cod_ceg === state.ceg && a.janela_completa)
      .sort((a, b) => a.mes_fim_historico.localeCompare(b.mes_fim_historico))
      .slice(-18);

    state.lastProjection = {
      usina,
      idRef,
      histAc,
      baselineProj,
      planProj,
      simProj,
      lastRes,
      lastNoExp,
      minFidRes,
      riskMonths,
      margem,
      merged,
      planHoursByMonth,
      simHoursByMonth
    };
    showBanner(state.dados.sql_aviso || '', false);
    renderKpis();
    renderHeadroom();
    renderCharts();
    renderEditor();
    renderEventsTable();
    renderProjectionTable();
    updateButtonsState();
  } catch (error) {
    showBanner(error.message || 'Erro ao calcular projeção FID.', true);
  }
}

function renderKpis() {
  const { lastRes, lastNoExp, minFidRes, riskMonths, idRef, simProj } = state.lastProjection;

  const idCard = document.querySelector('#kpi-card-id');
  const fidCard = document.querySelector('#kpi-card-fid');
  const riskCard = document.querySelector('#kpi-card-risk');
  [idCard, fidCard, riskCard].forEach((c) => c.classList.remove('sim-kpi-ok', 'sim-kpi-warn', 'sim-kpi-alert'));

  const idProj = lastRes?.id_verificado;
  const ganhoExpPp = state.aplicarExpurgos && idProj != null && lastNoExp?.id_verificado != null
    ? (idProj - lastNoExp.id_verificado) * 100
    : 0;
  document.querySelector('#kpi-id-proj').textContent = fmtPct(idProj, 3);
  document.querySelector('#kpi-id-delta').textContent =
    `Janela ${fmtMes(lastRes?.mes)} · Ref: ${fmtPct(idRef, 3)}`
    + (ganhoExpPp > 0.0005 ? ` · Expurgo ONS: +${fmtNum(ganhoExpPp, 2)} p.p.` : '');
  if (lastRes?.fid_bruto != null) {
    idCard.classList.add(lastRes.fid_bruto >= 1 ? 'sim-kpi-ok' : 'sim-kpi-alert');
  }

  const fidMra = lastRes?.fid_mra;
  const fidBruto = lastRes?.fid_bruto;
  document.querySelector('#kpi-fid-mra').textContent = fidBruto !== null ? fmtNum(fidBruto, 5) : '—';
  if (fidBruto !== null) {
    if (fidBruto >= 1.0) fidCard.classList.add('sim-kpi-ok');
    else if (fidBruto >= 0.99) fidCard.classList.add('sim-kpi-warn');
    else fidCard.classList.add('sim-kpi-alert');
  }
  document.querySelector('#kpi-fid-sub').textContent = minFidRes
    ? `FID MRA: ${fmtNum(fidMra, 5)} · Pior: ${fmtNum(minFidRes.fid_bruto, 4)} (${fmtMes(minFidRes.mes)})`
    : '—';

  const totalHdp = simProj.plano.reduce((s, r) => s + (r.HDP || 0), 0);
  const totalExp = simProj.plano.reduce((s, r) => s + (r.HRD || 0) + (r.HDCE || 0), 0);
  document.querySelector('#kpi-taxas').textContent = `${fmtPct(lastRes?.teifa, 2)} / ${fmtPct(lastRes?.teip, 2)}`;
  document.querySelector('#kpi-taxas-sub').textContent =
    `HDP: ${fmtNum(totalHdp, 0)} h · Expurgo (HRD/HDCE): ${fmtNum(totalExp, 0)} h`;

  document.querySelector('#kpi-risk-months').textContent = `${riskMonths} / ${state.horizonte}`;
  document.querySelector('#kpi-risk-sub').textContent = riskMonths
    ? 'Atenção: risco de impacto no MRA'
    : 'Sem risco de penalização no horizonte';
  riskCard.classList.add(riskMonths ? 'sim-kpi-alert' : 'sim-kpi-ok');
}

function renderHeadroom() {
  const { margem } = state.lastProjection;
  const badge = document.querySelector('#headroom-badge');
  const box = document.querySelector('#sim-headroom-box');
  if (!margem) {
    badge.textContent = 'Janela incompleta';
    box.textContent = 'Janela incompleta para cálculo de margem de segurança.';
    return;
  }
  const posHdp = margem.margem_horas_hdp_ug_media >= 0;
  const posHdf = margem.margem_horas_hdf_ug_media >= 0;
  const deltaIdPp = (margem.id_atual - margem.id_ref) * 100;
  badge.textContent = `Fim ${fmtMes(margem.mes)} · FID ${fmtNum(margem.fid_atual, 3)}`;

  const grid = document.createElement('div');
  grid.className = 'sim-headroom-grid';

  const makeCard = (title, code, hours, days, isPos) => {
    const item = document.createElement('div');
    item.className = `sim-headroom-item ${isPos ? 'is-pos' : 'is-neg'}`;

    const top = document.createElement('div');
    top.className = 'sim-headroom-top';
    const lbl = document.createElement('span');
    lbl.textContent = title;
    const tag = document.createElement('span');
    tag.className = `sim-badge ${code === 'HDP' ? 'sim-badge-warn' : 'sim-badge-danger'}`;
    tag.textContent = code;
    top.append(lbl, tag);

    const val = document.createElement('strong');
    val.className = isPos ? 'is-ok' : 'is-bad';
    val.textContent = `${isPos ? '+' : ''}${fmtNum(hours, 0)} h`;

    const sub = document.createElement('div');
    sub.className = 'sim-headroom-sub';
    const statusBadge = document.createElement('span');
    statusBadge.className = `sim-badge ${isPos ? 'sim-badge-ok' : 'sim-badge-danger'}`;
    statusBadge.textContent = isPos ? 'Folga' : 'Déficit';
    const daysText = document.createElement('span');
    daysText.textContent = `${fmtNum(Math.abs(days), 1)} dias · 1 UG média`;
    sub.append(statusBadge, daysText);

    item.append(top, val, sub);
    return item;
  };

  grid.append(
    makeCard('Parada Programada', 'HDP', margem.margem_horas_hdp_ug_media, margem.margem_dias_hdp_ug_media, posHdp),
    makeCard('Parada Forçada', 'HDF', margem.margem_horas_hdf_ug_media, margem.margem_dias_hdf_ug_media, posHdf)
  );

  const foot = document.createElement('div');
  foot.className = 'sim-headroom-foot';
  [
    ['UG média', `${fmtNum(margem.pot_media_mw, 1)} MW`, ''],
    ['ID projetado', fmtPct(margem.id_atual, 2), ''],
    ['ID referência', fmtPct(margem.id_ref, 2), ''],
    ['Margem ID', `${deltaIdPp >= 0 ? '+' : ''}${fmtNum(deltaIdPp, 2)} p.p.`, deltaIdPp >= 0 ? 'is-ok' : 'is-bad']
  ].forEach(([label, value, cls]) => {
    const cell = document.createElement('div');
    const sp = document.createElement('span');
    sp.textContent = label;
    const st = document.createElement('strong');
    if (cls) st.className = cls;
    st.textContent = value;
    cell.append(sp, st);
    foot.append(cell);
  });

  box.replaceChildren(grid, foot);
}

/** Monta a série mês a mês de horas entrando/saindo da janela 60m e o saldo acumulado para FID = 1 (h·UG). */
function buildMonthlyFlowSeries(simProj) {
  const horasPorMes = new Map();
  const addMes = (mes, prog, forc) => {
    const prev = horasPorMes.get(mes) || { prog: 0, forc: 0, total: 0 };
    prev.prog += prog;
    prev.forc += forc;
    prev.total = prev.prog + prev.forc;
    horasPorMes.set(mes, prev);
  };

  const base = mesDe(state.dados.mes_base);
  for (const h of (state.dados.horas || [])) {
    if (h.cod_ceg !== state.ceg) continue;
    const m = mesDe(h.data);
    if (m > base) continue;
    addMes(m, (Number(h.HDP) || 0) + (Number(h.HEDP) || 0), (Number(h.HDF) || 0) + (Number(h.HEDF) || 0));
  }
  for (const item of (simProj.plano || [])) {
    addMes(
      mesDe(item.mes),
      (Number(item.HDP) || 0) + (Number(item.HEDP) || 0),
      (Number(item.HDF) || 0) + (Number(item.HEDF) || 0)
    );
  }

  return simProj.resultados.map((r) => {
    const mesEntrando = mesDe(r.mes);
    const mesSaindo = mesDe(r.mes_excluido || moverMes(r.mes, -60));
    const ent = horasPorMes.get(mesEntrando) || { prog: 0, forc: 0, total: 0 };
    const sai = horasPorMes.get(mesSaindo) || { prog: 0, forc: 0, total: 0 };
    const saindoTotal = Number(sai.total.toFixed(2));
    const entrandoTotal = Number(ent.total.toFixed(2));
    const saldoAcumulado = Number.isFinite(r.margem_horas_hdp_ug_media)
      ? Number(r.margem_horas_hdp_ug_media.toFixed(2))
      : null;
    return {
      mes: mesEntrando,
      mesSaindo,
      saindoTotal,
      saindoProg: Number(sai.prog.toFixed(2)),
      saindoForc: Number(sai.forc.toFixed(2)),
      entrandoTotal,
      entrandoNeg: Number((-entrandoTotal).toFixed(2)),
      entrandoProg: Number(ent.prog.toFixed(2)),
      entrandoForc: Number(ent.forc.toFixed(2)),
      saldoMensal: Number((saindoTotal - entrandoTotal).toFixed(2)),
      saldoAcumulado,
      saldoAcumuladoDias: saldoAcumulado !== null ? Number((saldoAcumulado / 24).toFixed(1)) : null,
      fidBruto: r.fid_bruto
    };
  });
}

function renderCharts() {
  if (!state.lastProjection || !state.chartFid) return;
  const p = palette();
  const { usina, baselineProj, planProj, simProj, idRef } = state.lastProjection;
  const labels = simProj.resultados.map((r) => fmtMes(r.mes));
  const refPct = Number((idRef * 100).toFixed(4));
  const mob = window.innerWidth <= 860;
  const flowSeries = state.metricaSim === 'fluxo' ? buildMonthlyFlowSeries(simProj) : null;

  let series = [];
  let yAxis = {
    type: 'value',
    scale: true,
    axisLabel: { color: p.text, fontSize: 11 },
    splitLine: { lineStyle: { color: p.grid } }
  };

  if (state.metricaSim === 'id') {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses)';
    yAxis.axisLabel = { color: p.text, fontSize: 11, formatter: '{value}%' };
    Object.assign(yAxis, limitesEixoYComRef(refPct, 0.5, 2, 100));
    series = [
      {
        name: 'Sem novas indisponibilidades',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        lineStyle: { color: p.green, type: 'dashed', width: 2 },
        itemStyle: { color: p.green },
        data: baselineProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(4)) : null))
      },
      {
        name: 'Com Paradas Programadas (Plano)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.blue, width: 2.5 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(4)) : null))
      },
      {
        name: 'Cenário Simulado (Ativo)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 6,
        lineStyle: { color: p.amber, width: 3 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(4)) : null)),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 2 },
          label: { formatter: `Ref.: ${fmtNum(refPct, 2)}%`, position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: refPct }]
        }
      }
    ];
  } else if (state.metricaSim === 'fid') {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses) · FID Bruto / MRA';
    Object.assign(yAxis, limitesEixoYComRef(1, 0.005, 4));
    series = [
      {
        name: 'FID Bruto · Sem paradas',
        type: 'line',
        symbol: 'none',
        lineStyle: { color: p.green, type: 'dashed', width: 2 },
        itemStyle: { color: p.green },
        data: baselineProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(5)) : null))
      },
      {
        name: 'FID Bruto · Plano Plurianual',
        type: 'line',
        symbolSize: 5,
        lineStyle: { color: p.blue, width: 2.5 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(5)) : null))
      },
      {
        name: 'FID Bruto · Cenário Simulado',
        type: 'line',
        symbolSize: 6,
        lineStyle: { color: p.amber, width: 3 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(5)) : null)),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 2 },
          label: { formatter: 'Limite MRA = 1,000', position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: 1 }]
        }
      },
      {
        name: 'FID MRA · Simulado',
        type: 'line',
        symbol: 'none',
        lineStyle: { color: p.navy, type: 'dotted', width: 2 },
        itemStyle: { color: p.navy },
        data: simProj.resultados.map((r) => (r.fid_mra !== null ? Number(r.fid_mra.toFixed(5)) : null))
      }
    ];
  } else if (state.metricaSim === 'fluxo') {
    document.querySelector('#sim-chart-fid-title').textContent = `${usina.usina} — Entrada, Saída Mensal e Saldo Acumulado (FID = 1)`;
    const barGreen = p.dark ? '#2b8a57' : '#2e7d52';
    const barRed = p.dark ? '#d9534f' : '#c0504d';
    const lineBlue = p.dark ? '#4ea1ff' : '#3b82f6';
    yAxis = [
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
        nameTextStyle: { color: lineBlue, fontSize: 11, fontWeight: 600 },
        scale: false,
        axisLine: { show: true, lineStyle: { color: lineBlue } },
        axisLabel: { color: lineBlue, fontSize: 11, formatter: (v) => fmtNum(v, 0) },
        splitLine: { show: false }
      }
    ];
    series = [
      {
        name: 'Saindo (-60m)',
        type: 'bar',
        yAxisIndex: 0,
        stack: 'fluxo60m',
        barMaxWidth: 38,
        itemStyle: { color: barGreen, borderRadius: [3, 3, 0, 0] },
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
        barMaxWidth: 38,
        itemStyle: { color: barRed, borderRadius: [0, 0, 3, 3] },
        data: flowSeries.map((f) => f.entrandoNeg)
      },
      {
        name: 'Saldo acumulado FID = 1 (h·UG)',
        type: 'line',
        yAxisIndex: 1,
        smooth: false,
        symbol: 'circle',
        symbolSize: 6,
        z: 5,
        lineStyle: { color: lineBlue, width: 2.5 },
        itemStyle: { color: lineBlue },
        data: flowSeries.map((f) => f.saldoAcumulado),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 1.5 },
          label: { formatter: 'FID = 1 (0 h)', position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: 0 }]
        }
      }
    ];
  } else {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses) · TEIFa & TEIP';
    yAxis.axisLabel = { color: p.text, fontSize: 11, formatter: '{value}%' };
    yAxis.scale = false;
    series = [
      {
        name: 'TEIFa Simulada (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.red, width: 2.5 },
        itemStyle: { color: p.red },
        data: simProj.resultados.map((r) => (r.teifa !== null ? Number((r.teifa * 100).toFixed(4)) : null))
      },
      {
        name: 'TEIP Simulada (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.amber, width: 2.5 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.teip !== null ? Number((r.teip * 100).toFixed(4)) : null))
      },
      {
        name: 'TEIP Plano (%)',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        lineStyle: { type: 'dashed', color: p.blue, width: 2 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.teip !== null ? Number((r.teip * 100).toFixed(4)) : null))
      }
    ];
  }

  state.chartFid.setOption({
    animationDuration: 300,
    textStyle: { fontFamily: 'Inter, "Segoe UI", sans-serif' },
    tooltip: {
      trigger: 'axis',
      appendToBody: !mob,
      confine: mob,
      backgroundColor: p.bg,
      borderColor: p.tooltipBorder,
      textStyle: { color: p.tooltipText, fontSize: 12 },
      extraCssText: `z-index: 9999; box-shadow: 0 8px 24px rgba(6,36,61,0.16); border-radius: 8px; max-width: ${mob ? '270px' : '360px'}; white-space: normal;`,
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        if (state.metricaSim === 'fluxo' && flowSeries) {
          const idx = items[0]?.dataIndex ?? 0;
          const f = flowSeries[idx];
          if (!f) return '';
          const markerByName = (name) => items.find((it) => it.seriesName === name)?.marker || '';
          const deltaPrefix = f.saldoMensal > 0 ? '+' : '';
          const detSaindo = f.saindoForc > 0 ? ` <span style="opacity:.75">(Prog: ${fmtNum(f.saindoProg, 1)} · Forç: ${fmtNum(f.saindoForc, 1)})</span>` : '';
          const detEntrando = f.entrandoForc > 0 ? ` <span style="opacity:.75">(Prog: ${fmtNum(f.entrandoProg, 1)} · Forç: ${fmtNum(f.entrandoForc, 1)})</span>` : '';
          const acumMarker = markerByName('Saldo acumulado FID = 1 (h·UG)');
          let acumHtml = `${acumMarker} Saldo acumulado (FID = 1): <strong>—</strong>`;
          if (f.saldoAcumulado !== null) {
            const acumPrefix = f.saldoAcumulado > 0 ? '+' : '';
            const acumTone = f.saldoAcumulado >= 0 ? 'folga até FID = 1' : 'déficit para FID = 1';
            const fidDet = Number.isFinite(f.fidBruto) ? ` · FID ${fmtNum(f.fidBruto, 4)}` : '';
            acumHtml = `${acumMarker} Saldo acumulado (FID = 1): <strong>${acumPrefix}${fmtNum(f.saldoAcumulado, 1)} h·UG</strong>`
              + `<br/><span style="opacity:.8;padding-left:14px">${fmtNum(Math.abs(f.saldoAcumuladoDias), 1)} dias-UG · ${acumTone}${fidDet}</span>`;
          }
          const safePlantName = escapeHtml(usina.usina);
          return `<strong>${safePlantName} · ${escapeHtml(fmtMes(f.mes))}</strong><br/>`
            + `${markerByName('Saindo (-60m)')} Saindo (${escapeHtml(fmtMes(f.mesSaindo))}, -60m): <strong>+${fmtNum(f.saindoTotal, 1)} h·UG</strong>${detSaindo}<br/>`
            + `${markerByName('Entrando (Mês)')} Entrando (${escapeHtml(fmtMes(f.mes))}): <strong>-${fmtNum(f.entrandoTotal, 1)} h·UG</strong>${detEntrando}<br/>`
            + `<span style="opacity:.8">Variação no mês: <strong>${deltaPrefix}${fmtNum(f.saldoMensal, 1)} h·UG</strong></span><br/>`
            + acumHtml;
        }
        const header = `<strong>${escapeHtml(usina.usina)} · ${escapeHtml(items[0]?.axisValue || '')}</strong>`;
        const lines = items.map((item) => {
          const formatted = state.metricaSim === 'fid'
            ? fmtNum(item.value, 5)
            : `${fmtNum(item.value, 3)}%`;
          return `${item.marker} ${escapeHtml(item.seriesName)}: <strong>${formatted}</strong>`;
        }).join('<br/>');
        const notaJupia = usina.cod_ceg === CEG_JUPIA && state.metricaSim !== 'taxas'
          ? '<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.3);font-size:11px;line-height:1.35"><strong>Ref. específica (Portaria MME 709/2022):</strong> Jupiá utiliza TEIF/IP individuais (3,190% / 5,923% → 91,076%), diferentes do padrão da Faixa 3 (94,761%).</div>'
          : '';
        return `${header}<br/>${lines}${notaJupia}`;
      }
    },
    legend: mob
      ? { top: 2, left: 6, right: 6, type: 'scroll', itemWidth: 14, itemHeight: 9, itemGap: 10, textStyle: { color: p.legendText, fontSize: 11 } }
      : { top: 4, left: 'center', textStyle: { color: p.legendText, fontSize: 12 } },
    toolbox: {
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
    },
    grid: {
      left: state.metricaSim === 'fluxo' ? 74 : 62,
      right: state.metricaSim === 'fluxo' ? (mob ? 56 : 82) : 24,
      top: 48,
      bottom: state.metricaSim === 'fluxo' ? 64 : 54
    },
    xAxis: {
      type: 'category',
      data: labels,
      name: state.metricaSim === 'fluxo' ? 'Mês de apuração (fim da janela)' : '',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel: { color: p.text, fontSize: 11 }
    },
    yAxis,
    dataZoom: [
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
    ],
    series
  }, true);
}

function populateEditMonthSelect() {
  const sel = document.querySelector('#sim-edit-month');
  const prev = state.mesEdicao;
  const opts = Array.from({ length: state.horizonte }, (_, i) => {
    const m = moverMes(state.dados.mes_base, i + 1);
    return new Option(fmtMes(m), m);
  });
  sel.replaceChildren(...opts);
  const valid = opts.some((o) => o.value === prev);
  state.mesEdicao = valid ? prev : (opts[0]?.value || null);
  sel.value = state.mesEdicao || '';
}

function renderEditor() {
  if (!state.lastProjection || !state.mesEdicao) return;
  const m = state.mesEdicao;
  const hp = horasMes(m);
  const ugs = getSelectedUgs();
  const { merged } = state.lastProjection;

  const paradasMes = (state.dados.manutencoes_mensal || []).filter(
    (p) => p.cod_ceg === state.ceg && mesDe(p.mes) === m
  );
  const mapaPlano = new Map(paradasMes.map((p) => [Number(p.ug), p]));
  const summaryEl = document.querySelector('#sim-plan-month-summary');

  if (paradasMes.length) {
    summaryEl.hidden = false;
    const parts = paradasMes.map((p) => {
      const expH = (p.hrd_expurgado || 0) + (p.hdce_expurgado || 0);
      const detExp = expH > 0 ? ` · Expurgo ONS: ${fmtNum(expH, 1)} h` : '';
      return `UG${String(p.ug).padStart(2, '0')}: HDP ${fmtNum(p.hdp_programado, 1)} h${detExp} (${p.eventos_resumo || ''})`;
    });
    summaryEl.textContent = `Plano plurianual (${fmtMes(m)}): ${parts.join('  ·  ')}`;
  } else {
    summaryEl.hidden = true;
    summaryEl.textContent = '';
  }

  const tbody = document.querySelector('#sim-editor-body');
  const rows = ugs.map((ug) => {
    const key = `${m}|${ug.ug}`;
    const ent = merged[key] || {};
    const pPlan = mapaPlano.get(Number(ug.ug));
    const manualSlot = state.edicoesManuais[key];
    const usadas = CAMPOS.reduce((s, c) => s + (Number(ent[c]) || 0), 0);
    const saldo = hp - usadas;

    const tr = document.createElement('tr');
    const tdUg = document.createElement('td');
    tdUg.textContent = `UG${String(ug.ug).padStart(2, '0')}`;
    const tdPot = document.createElement('td');
    tdPot.textContent = fmtNum(ug.potencia_mw, 2);
    const tdHp = document.createElement('td');
    tdHp.textContent = String(hp);
    tr.append(tdUg, tdPot, tdHp);

    CAMPOS.forEach((campo) => {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = String(hp);
      input.step = '0.01';
      input.value = String(ent[campo] ?? 0);
      input.setAttribute('aria-label', `${campo} UG ${ug.ug}`);

      const isPlanHdp = campo === 'HDP' && pPlan && (Number(ent[campo]) || 0) > 0;
      const isPlanExp = pPlan && (
        (campo === 'HRD' && (pPlan.hrd_expurgado || 0) > 0 && (Number(ent[campo]) || 0) > 0)
        || (campo === 'HDCE' && (pPlan.hdce_expurgado || 0) > 0 && (Number(ent[campo]) || 0) > 0)
      );
      if (isPlanHdp) {
        input.classList.add('has-plan');
        input.title = `HDP líquido do plano: ${fmtNum(pPlan.hdp_programado, 1)} h (${pPlan.eventos_resumo || ''})`;
      } else if (isPlanExp) {
        input.classList.add('has-expurgo');
        input.title = `Expurgo ONS (${campo}): ${fmtNum(campo === 'HRD' ? pPlan.hrd_expurgado : pPlan.hdce_expurgado, 1)} h [${pPlan.classificadores || ''}]`;
      }
      if (manualSlot && Object.prototype.hasOwnProperty.call(manualSlot, campo)) {
        input.classList.add('has-manual');
      }

      input.addEventListener('change', () => {
        const val = input.value === '' ? 0 : Number(input.value);
        if (!Number.isFinite(val) || val < 0) {
          input.value = String(ent[campo] ?? 0);
          return;
        }
        const currentSlot = state.edicoesManuais[key] === null ? {} : { ...(merged[key] || {}), ...(state.edicoesManuais[key] || {}) };
        currentSlot[campo] = Number(val.toFixed(2));
        state.edicoesManuais[key] = currentSlot;
        recalculateAndRender();
      });
      td.append(input);
      tr.append(td);
    });

    const tdSaldo = document.createElement('td');
    tdSaldo.textContent = fmtNum(saldo, 2);
    if (saldo < -1e-6) tdSaldo.className = 'sim-saldo-invalid';
    tr.append(tdSaldo);
    return tr;
  });

  tbody.replaceChildren(...rows);
}

function renderEventsTable() {
  const tbody = document.querySelector('#sim-events-body');
  const activeEvents = state.eventosSimulados.filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg);
  const activeExclusions = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  const countEl = document.querySelector('#sim-events-count');
  countEl.textContent = `${activeEvents.length} evento(s)${activeExclusions.length ? ' · substituindo MPPs oficiais na janela' : ''}`;
  document.querySelector('#btn-clear-events').disabled = activeEvents.length === 0 && activeExclusions.length === 0;

  if (!activeEvents.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 11;
    td.textContent = 'Nenhum evento simulado adicionado. Clique em "+ Simular Parada / Estresse" ou "Recalcular MPPs" para testar cenários.';
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = activeEvents.map((ev) => {
    const tr = document.createElement('tr');
    const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    const cells = [
      ev.ug === 'ALL' ? 'Todas UGs' : `UG${String(ev.ug).padStart(2, '0')}`,
      fmtDia(ev.data_inicio),
      fmtDia(ev.data_fim),
      ev.campo_impacto,
      ev.classificacao || 'GUM',
      ev.retorno_diario ? 'Sim (12h)' : 'Não (24h)',
      `${fmtNum(preview.horas_brutas, 1)} h`,
      `${fmtNum(preview.expurgo_horas, 1)} h`,
      `${fmtNum(preview.indisponibilidade_horas, 1)} h`,
      ev.descricao || '—'
    ];
    cells.forEach((val, cellIdx) => {
      const td = document.createElement('td');
      td.textContent = val;
      if (cellIdx === 9 && ev.auto_generated) {
        const tag = document.createElement('span');
        tag.className = 'mpp-auto-tag';
        tag.title = 'Calculada automaticamente (MPP)';
        tag.textContent = 'Auto';
        td.append(tag);
      }
      tr.append(td);
    });
    const tdAct = document.createElement('td');
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'sim-btn-mini';
    editBtn.textContent = 'Editar';
    editBtn.addEventListener('click', () => openEventModal(ev));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'sim-btn-mini sim-btn-danger';
    delBtn.style.marginLeft = '6px';
    delBtn.textContent = 'Remover';
    delBtn.addEventListener('click', () => {
      state.eventosSimulados = state.eventosSimulados.filter((item) => item._uid !== ev._uid);
      recalculateAndRender();
    });
    tdAct.append(editBtn, delBtn);
    tr.append(tdAct);
    return tr;
  });
  tbody.replaceChildren(...rows);
}

function renderProjectionTable() {
  const { simProj, simHoursByMonth } = state.lastProjection;
  document.querySelector('#sim-table-count').textContent = `${simProj.resultados.length} ${simProj.resultados.length === 1 ? 'mês' : 'meses'}`;
  const tbody = document.querySelector('#sim-projection-body');
  const planoByMes = new Map();
  for (const p of simProj.plano) {
    let acc = planoByMes.get(p.mes);
    if (!acc) {
      acc = { hdp: 0, exp: 0 };
      planoByMes.set(p.mes, acc);
    }
    acc.hdp += p.HDP || 0;
    acc.exp += (p.HRD || 0) + (p.HDCE || 0);
  }
  const rows = simProj.resultados.map((r) => {
    const tr = document.createElement('tr');
    const isAlert = r.fid_bruto !== null && r.fid_bruto < 1;
    tr.className = isAlert ? 'sim-row-alert' : 'sim-row-ok';
    const mesTotals = planoByMes.get(r.mes);
    const hdpMes = mesTotals ? mesTotals.hdp : 0;
    const expMes = mesTotals ? mesTotals.exp : 0;

    const fidBadgeCls = r.fid_bruto === null
      ? 'sim-badge sim-badge-neutral'
      : r.fid_bruto >= 1
        ? 'sim-badge sim-badge-ok'
        : r.fid_bruto >= 0.99
          ? 'sim-badge sim-badge-warn'
          : 'sim-badge sim-badge-danger';

    const cols = [
      { strong: fmtMes(r.mes) },
      fmtMes(r.mes_referencia_contabil),
      `${fmtMes(r.mes_inicio_historico)}–${fmtMes(r.mes)}`,
      fmtMes(r.mes_excluido),
      fmtNum(hdpMes, 1),
      expMes > 0 ? { span: fmtNum(expMes, 1), cls: 'sim-num-pos' } : fmtNum(0, 1),
      fmtNum(simHoursByMonth[r.mes] || 0, 1),
      fmtPct(r.teifa, 3),
      fmtPct(r.teip, 3),
      { strong: fmtPct(r.id_verificado, 3) },
      fmtPct(r.id_referencia, 3),
      { badge: fmtNum(r.fid_bruto, 5), cls: fidBadgeCls },
      fmtNum(r.fid_mra, 5)
    ];
    cols.forEach((cell) => {
      const td = document.createElement('td');
      if (cell && typeof cell === 'object') {
        if ('strong' in cell) {
          const st = document.createElement('strong');
          st.textContent = cell.strong;
          td.append(st);
        } else if ('badge' in cell) {
          const sp = document.createElement('span');
          sp.className = cell.cls;
          sp.textContent = cell.badge;
          td.append(sp);
        } else if ('span' in cell) {
          const sp = document.createElement('span');
          sp.className = cell.cls;
          sp.textContent = cell.span;
          td.append(sp);
        }
      } else {
        td.textContent = String(cell);
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

function exportProjectionCsv() {
  if (!state.lastProjection) return;
  const { usina, simProj, simHoursByMonth } = state.lastProjection;
  const header = [
    'Competencia', 'MesContabil', 'Janela60m', 'MesSaindo',
    'HDP_Mes_h', 'Expurgo_ONS_h', 'Simulado_h',
    'TEIFa_pct', 'TEIP_pct', 'ID_Verif_pct', 'ID_Ref_pct', 'FID_Bruto', 'FID_MRA'
  ];
  const lines = [header.join(';')];
  for (const r of simProj.resultados) {
    const itensMes = simProj.plano.filter((p) => p.mes === r.mes);
    const hdpMes = itensMes.reduce((s, p) => s + (p.HDP || 0), 0);
    const expMes = itensMes.reduce((s, p) => s + (p.HRD || 0) + (p.HDCE || 0), 0);
    lines.push([
      r.mes,
      r.mes_referencia_contabil,
      `${r.mes_inicio_historico}..${r.mes}`,
      r.mes_excluido,
      hdpMes.toFixed(2),
      expMes.toFixed(2),
      (simHoursByMonth[r.mes] || 0).toFixed(2),
      r.teifa != null ? (r.teifa * 100).toFixed(4) : '',
      r.teip != null ? (r.teip * 100).toFixed(4) : '',
      r.id_verificado != null ? (r.id_verificado * 100).toFixed(4) : '',
      r.id_referencia != null ? (r.id_referencia * 100).toFixed(4) : '',
      r.fid_bruto != null ? r.fid_bruto.toFixed(6) : '',
      r.fid_mra != null ? r.fid_mra.toFixed(6) : ''
    ].join(';'));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `projecao_fid_${usina.sigla || usina.cod_ceg}_${state.dados.mes_base}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function updateButtonsState() {
  const usina = getSelectedUsina();
  const canSavePlant = state.canSaveScenario && (!usina?.plantId || canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', usina.plantId, 'SIMULADOR_FID'));
  const canCommitPlant = state.canCommitProduction && (!usina?.plantId || canAccess('PLANEJAMENTO', 'GRAVAR_PRODUCAO', usina.plantId, 'SIMULADOR_FID'));
  document.querySelector('#btn-open-save').hidden = !canSavePlant;
  const commitBtn = document.querySelector('#btn-open-commit');
  commitBtn.hidden = !canCommitPlant || !state.dados?.sql_conectado;
  const plantEvents = state.eventosSimulados.filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg);
  commitBtn.disabled = plantEvents.length === 0;
}

function populatePoloAndPlantSelects() {
  const poloSel = document.querySelector('#sim-polo');
  const polos = [...new Set((state.dados.usinas || []).map((u) => u.polo).filter(Boolean))].sort();
  poloSel.replaceChildren(
    new Option('Todos os polos', ''),
    ...polos.map((p) => new Option(p, p))
  );
  if (!polos.includes(state.polo)) state.polo = '';
  poloSel.value = state.polo;
  populatePlantSelects();
}

function populatePlantSelects() {
  const select = document.querySelector('#sim-usina');
  const filtered = (state.dados.usinas || []).filter((u) => !state.polo || u.polo === state.polo);
  select.replaceChildren(...filtered.map((u) => new Option(`${u.usina} (${u.sigla})`, u.cod_ceg)));
  if (!state.ceg || !filtered.some((u) => u.cod_ceg === state.ceg)) {
    state.ceg = filtered[0]?.cod_ceg || null;
  }
  select.value = state.ceg || '';
  onPlantChanged();
}

function updateHeaderSubtitle() {
  const sub = document.querySelector('#sim-subtitle');
  if (!sub) return;
  const usina = getSelectedUsina();
  if (!usina) {
    sub.textContent = '';
    sub.hidden = true;
    return;
  }
  const ugs = getSelectedUgs();
  const potTotal = ugs.reduce((s, g) => s + (Number(g.potencia_mw) || 0), 0);
  const parts = [
    `${usina.usina} (${usina.sigla})`,
    usina.polo,
    `${ugs.length} UGs (${fmtNum(potTotal, 1)} MW)`,
    `Faixa ${usina.faixa}`
  ].filter(Boolean);
  if (state.cenarioAtivo?.nome) parts.push(`Cenário: ${state.cenarioAtivo.nome}`);
  sub.textContent = parts.join(' · ');
  sub.hidden = false;
}

function setActiveScenarioSubtitle() {
  updateHeaderSubtitle();
}

function updateIdRefPresetChips() {
  const usina = getSelectedUsina();
  const btn22 = document.querySelector('#btn-reset-idref');
  const btn28 = document.querySelector('#btn-use-ref2028');
  if (!usina || !btn22 || !btn28) return;
  const ref22 = Number((usina.id_referencia * 100).toFixed(4));
  const fx = (state.dados?.projecao_faixas || []).find((f) => f.faixa === usina.faixa);
  const ref28 = fx?.id_proj_2028_pct ? Number(fx.id_proj_2028_pct.toFixed(4)) : null;
  const cur = Number(state.idRefPct);
  btn22.classList.toggle('is-active', Number.isFinite(cur) && Math.abs(cur - ref22) < 0.0005);
  btn28.disabled = ref28 === null;
  btn28.classList.toggle('is-active', ref28 !== null && Number.isFinite(cur) && Math.abs(cur - ref28) < 0.0005);
}

function onPlantChanged() {
  const usina = getSelectedUsina();
  if (!usina) return;
  state.idRefPct = Number((usina.id_referencia * 100).toFixed(4));
  state.edicoesManuais = {};
  document.querySelector('#sim-id-ref').value = state.idRefPct;
  updateIdRefPresetChips();
  updateHeaderSubtitle();
  const ugs = getSelectedUgs();

  const ugSel = document.querySelector('#ev-ug');
  ugSel.replaceChildren(
    ...ugs.map((g) => new Option(`UG${String(g.ug).padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`, String(g.ug))),
    new Option('Todas as UGs da UHE', 'ALL')
  );
  populateEditMonthSelect();
  recalculateAndRender();
}

function updateEventPreview() {
  const previewEl = document.querySelector('#ev-preview');
  try {
    const ev = readEventForm();
    const r = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    previewEl.textContent = `${r.duracao_dias} dia(s) · Bruto: ${fmtNum(r.horas_brutas, 1)} h · Expurgo: ${fmtNum(r.expurgo_horas, 1)} h (${r.destino_ons}) · Impacto ${r.campo_impacto}: ${fmtNum(r.indisponibilidade_horas, 1)} h · Meses: ${r.meses.map((m) => m.mes).join(', ')}`;
  } catch (err) {
    previewEl.textContent = err.message;
  }
}

function openEventModal(existingEv = null) {
  state.editingEventUid = existingEv ? existingEv._uid : null;
  document.querySelector('#modal-event-title').textContent = existingEv
    ? 'Editar Manutenção ou Estresse Simulado'
    : 'Adicionar Manutenção ou Estresse';
  document.querySelector('#btn-submit-event').textContent = existingEv
    ? 'Salvar Alterações'
    : 'Adicionar ao Cenário';

  const nextMonth = moverMes(state.dados.mes_base, 1);
  document.querySelector('#ev-ug').value = existingEv ? String(existingEv.ug) : (getSelectedUgs()[0] ? String(getSelectedUgs()[0].ug) : 'ALL');
  document.querySelector('#ev-campo').value = existingEv?.campo_impacto || 'HDP';
  document.querySelector('#ev-inicio').value = existingEv?.data_inicio || `${nextMonth}-01`;
  document.querySelector('#ev-fim').value = existingEv?.data_fim || `${nextMonth}-10`;
  document.querySelector('#ev-classificacao').value = existingEv?.classificacao || 'GUM';
  document.querySelector('#ev-horas-brutas').value = existingEv?.horas_brutas != null ? String(existingEv.horas_brutas) : '';
  document.querySelector('#ev-expurgo').value = existingEv ? String(existingEv.expurgo_horas >= 99999 ? 0 : (existingEv.expurgo_horas || 0)) : '0';
  document.querySelector('#ev-retorno').checked = Boolean(existingEv?.retorno_diario);
  document.querySelector('#ev-descricao').value = existingEv?.descricao || '';
  updateEventPreview();
  document.querySelector('#modal-sim-event').showModal();
}

function readEventForm() {
  const cls = document.querySelector('#ev-classificacao').value || 'GUM';
  const clsInfo = (state.dados?.classificacoes_ons || []).find((c) => c.codigo === cls);
  const expVal = Number(document.querySelector('#ev-expurgo').value) || 0;
  const retorno = document.querySelector('#ev-retorno').checked;
  const brutoRaw = document.querySelector('#ev-horas-brutas').value;
  return {
    _uid: state.editingEventUid || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    cod_ceg: state.ceg,
    ug: document.querySelector('#ev-ug').value,
    campo_impacto: document.querySelector('#ev-campo').value,
    data_inicio: document.querySelector('#ev-inicio').value,
    data_fim: document.querySelector('#ev-fim').value,
    classificacao: cls,
    retorno_diario: retorno,
    horas_brutas: brutoRaw === '' ? undefined : Number(brutoRaw),
    expurgada: expVal > 0 || Boolean(clsInfo?.expurgo_integral),
    expurgo_horas: clsInfo?.expurgo_integral && expVal === 0 ? 999999 : expVal,
    destino_expurgo: clsInfo?.destino_expurgo || 'HRD',
    descricao: document.querySelector('#ev-descricao').value.trim()
  };
}

function createBulkUid() {
  return `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getMaintenanceTypeOptions(codCeg = null) {
  const map = new Map();
  for (const t of (state.dados?.tipos_manutencao || [])) {
    const code = String(t.code || '').trim().toUpperCase();
    if (code && !map.has(code)) {
      map.set(code, t.name && t.name !== code ? `${code} — ${t.name}` : code);
    }
  }
  for (const ev of (state.dados?.manutencoes_eventos || [])) {
    if (codCeg && ev.cod_ceg !== codCeg) continue;
    const code = String(ev.tipo_manut || '').trim().toUpperCase();
    if (code && !map.has(code)) {
      map.set(code, code);
    }
  }
  return [...map.entries()]
    .map(([code, label]) => ({ code, label }))
    .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR'));
}

function createDefaultBulkRow(codCeg, baseRow = null) {
  if (baseRow) {
    return {
      ...baseRow,
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false
    };
  }
  const ugs = getUgsForPlant(codCeg);
  const nextMonth = moverMes(state.dados.mes_base, 1);
  return {
    _uid: createBulkUid(),
    _isDefaultPlaceholder: false,
    ug: ugs[0] ? String(ugs[0].ug) : 'ALL',
    tipo_codigo: bulkState.tipoFiltro || '',
    campo_impacto: 'HDP',
    data_inicio: `${nextMonth}-01`,
    data_fim: `${nextMonth}-10`,
    classificacao: 'GUM',
    horas_brutas: '',
    expurgo_horas: 0,
    retorno_diario: false,
    descricao: ''
  };
}

function eventToBulkRow(ev) {
  return {
    _uid: ev._uid || createBulkUid(),
    _isDefaultPlaceholder: false,
    ug: ev.ug != null ? String(ev.ug) : 'ALL',
    tipo_codigo: String(ev.tipo_codigo || ev.tipo_manut || '').trim().toUpperCase(),
    campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto) ? ev.campo_impacto : 'HDP',
    data_inicio: String(ev.data_inicio || '').slice(0, 10),
    data_fim: String(ev.data_fim || '').slice(0, 10),
    classificacao: ev.classificacao || 'GUM',
    horas_brutas: ev.horas_brutas != null && ev.horas_brutas !== '' ? String(ev.horas_brutas) : '',
    expurgo_horas: ev.expurgo_horas >= 99999 ? 0 : (Number(ev.expurgo_horas) || 0),
    retorno_diario: Boolean(ev.retorno_diario),
    descricao: ev.descricao || ''
  };
}

function bulkRowToEvent(row, codCeg) {
  const cls = row.classificacao || 'GUM';
  const clsInfo = (state.dados?.classificacoes_ons || []).find((c) => c.codigo === cls);
  const expVal = Math.max(0, Number(row.expurgo_horas) || 0);
  const brutoRaw = row.horas_brutas === '' || row.horas_brutas === null || row.horas_brutas === undefined
    ? undefined
    : Number(row.horas_brutas);
  return {
    _uid: row._uid || createBulkUid(),
    cod_ceg: codCeg,
    ug: String(row.ug || 'ALL'),
    tipo_codigo: String(row.tipo_codigo || '').trim().toUpperCase(),
    campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(row.campo_impacto) ? row.campo_impacto : 'HDP',
    data_inicio: String(row.data_inicio || '').slice(0, 10),
    data_fim: String(row.data_fim || '').slice(0, 10),
    classificacao: cls,
    retorno_diario: Boolean(row.retorno_diario),
    horas_brutas: brutoRaw,
    expurgada: expVal > 0 || Boolean(clsInfo?.expurgo_integral),
    expurgo_horas: clsInfo?.expurgo_integral && expVal === 0 ? 999999 : expVal,
    destino_expurgo: clsInfo?.destino_expurgo || 'HRD',
    descricao: String(row.descricao || '').trim()
  };
}

function getBulkRows(codCeg = bulkState.ceg) {
  if (!codCeg) return [];
  if (!bulkState.draftsByCeg.has(codCeg)) {
    const existing = state.eventosSimulados
      .filter((ev) => (ev.cod_ceg ? ev.cod_ceg === codCeg : codCeg === state.ceg))
      .map(eventToBulkRow);
    if (existing.length) {
      bulkState.draftsByCeg.set(codCeg, existing);
    } else {
      const placeholder = createDefaultBulkRow(codCeg);
      placeholder._isDefaultPlaceholder = true;
      bulkState.draftsByCeg.set(codCeg, [placeholder]);
    }
  }
  return bulkState.draftsByCeg.get(codCeg);
}

function setBulkFeedback(text = '', type = '') {
  const el = document.querySelector('#bulk-feedback');
  if (!el) return;
  el.textContent = text;
  el.className = `sim-feedback${type ? ` is-${type}` : ''}`;
}

function getOfficialPlanEventsForPlant(codCeg, tipoFiltro = bulkState.tipoFiltro) {
  if (!codCeg || !state.dados) return [];
  const mesMin = moverMes(state.dados.mes_base, 1);
  const mesMax = moverMes(state.dados.mes_base, state.horizonte);
  const minDate = `${mesMin}-01`;
  const maxDate = `${mesMax}-31`;
  const tipoNorm = String(tipoFiltro || '').trim().toUpperCase();
  return (state.dados.manutencoes_eventos || []).filter((ev) => (
    ev.cod_ceg === codCeg
    && ev.ativa_no_plano !== false
    && ev.numero_ug != null
    && ev.data_inicio
    && ev.data_fim
    && ev.data_fim >= minDate
    && ev.data_inicio <= maxDate
    && (!tipoNorm || String(ev.tipo_manut || '').trim().toUpperCase() === tipoNorm)
  ));
}

function populateBulkTypeFilter(codCeg) {
  const sel = document.querySelector('#bulk-tipo-filtro');
  if (!sel) return;
  const opts = getMaintenanceTypeOptions(codCeg);
  sel.replaceChildren(
    new Option('Todos os tipos', ''),
    ...opts.map((t) => new Option(t.label, t.code))
  );
  if (bulkState.tipoFiltro && !opts.some((t) => t.code === bulkState.tipoFiltro)) {
    bulkState.tipoFiltro = '';
  }
  sel.value = bulkState.tipoFiltro;
}

function getVisibleBulkRows(codCeg = bulkState.ceg) {
  const all = getBulkRows(codCeg);
  const tipoNorm = String(bulkState.tipoFiltro || '').trim().toUpperCase();
  if (!tipoNorm) return all;
  return all.filter((r) => r._isDefaultPlaceholder || String(r.tipo_codigo || '').trim().toUpperCase() === tipoNorm);
}

function renderBulkPlantMeta(codCeg) {
  const metaEl = document.querySelector('#bulk-plant-meta');
  const usina = getUsinaByCeg(codCeg);
  if (!usina || !metaEl) return;
  const ugs = getUgsForPlant(codCeg);
  const potTotal = ugs.reduce((s, g) => s + (Number(g.potencia_mw) || 0), 0);
  const planEvents = getOfficialPlanEventsForPlant(codCeg);
  const pills = [
    usina.polo ? `Polo: ${usina.polo}` : null,
    `${ugs.length} UGs (${fmtNum(potTotal, 1)} MW)`,
    `ID Ref: ${fmtPct(usina.id_referencia, 2)}`,
    `Plano no horizonte: ${planEvents.length} evento(s)`
  ].filter(Boolean);
  metaEl.replaceChildren(...pills.map((txt) => {
    const sp = document.createElement('span');
    sp.className = 'sim-pill';
    sp.textContent = txt;
    return sp;
  }));

  const importBtn = document.querySelector('#btn-bulk-import-plan');
  if (importBtn) {
    importBtn.disabled = planEvents.length === 0;
    importBtn.textContent = planEvents.length > 0
      ? `Carregar Plano da Usina (${planEvents.length})`
      : 'Carregar Plano da Usina (0)';
  }

  const canSavePlant = state.canSaveScenario && (!usina.plantId || canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', usina.plantId, 'SIMULADOR_FID'));
  const saveBtn = document.querySelector('#btn-bulk-apply-save');
  if (saveBtn) saveBtn.hidden = !canSavePlant;
}

function evaluateBulkRow(row, codCeg) {
  try {
    const ev = bulkRowToEvent(row, codCeg);
    const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    return { ok: true, ev, preview };
  } catch (err) {
    return { ok: false, error: err.message || 'Linha inválida.' };
  }
}

function updateBulkSummary() {
  const visibleRows = getVisibleBulkRows(bulkState.ceg);
  const allRows = getBulkRows(bulkState.ceg);
  const activeRows = visibleRows.filter((r) => !r._isDefaultPlaceholder);
  let validCount = 0;
  let invalidCount = 0;
  let totalBruto = 0;
  let totalExp = 0;
  let totalNet = 0;
  for (const row of activeRows) {
    const res = evaluateBulkRow(row, bulkState.ceg);
    if (res.ok) {
      validCount += 1;
      totalBruto += res.preview.horas_brutas;
      totalExp += res.preview.expurgo_horas;
      totalNet += res.preview.indisponibilidade_horas;
    } else {
      invalidCount += 1;
    }
  }
  const hiddenByFilter = allRows.filter((r) => !r._isDefaultPlaceholder).length - activeRows.length;
  const extraPlants = [...bulkState.touchedCegs].filter((c) => c !== bulkState.ceg).length;
  const parts = [
    `${validCount} linha(s) pronta(s)`,
    hiddenByFilter > 0 ? `${hiddenByFilter} oculta(s) pelo filtro` : null,
    invalidCount ? `${invalidCount} com erro` : null,
    `Bruto: ${fmtNum(totalBruto, 1)} h`,
    `Expurgo: ${fmtNum(totalExp, 1)} h`,
    `Líquido: ${fmtNum(totalNet, 1)} h`,
    extraPlants ? `+${extraPlants} outra(s) usina(s) editada(s)` : null
  ].filter(Boolean);
  const summaryEl = document.querySelector('#bulk-summary');
  if (summaryEl) summaryEl.textContent = parts.join(' · ');
}

function updateBulkRowImpactCell(tr, row, codCeg) {
  const cell = tr.querySelector('.bulk-impact-cell');
  if (!cell) return;
  const res = evaluateBulkRow(row, codCeg);
  if (res.ok) {
    tr.classList.remove('is-invalid');
    cell.textContent = `${fmtNum(res.preview.indisponibilidade_horas, 1)} h`;
    cell.title = `${res.preview.duracao_dias} dia(s) · Bruto: ${fmtNum(res.preview.horas_brutas, 1)} h · Expurgo: ${fmtNum(res.preview.expurgo_horas, 1)} h (${res.preview.destino_ons})`;
  } else {
    tr.classList.add('is-invalid');
    cell.textContent = 'Erro';
    cell.title = res.error;
  }
}

function renderBulkTable() {
  const tbody = document.querySelector('#bulk-events-body');
  if (!tbody || !bulkState.ceg) return;
  const codCeg = bulkState.ceg;
  const allRows = getBulkRows(codCeg);
  const rows = getVisibleBulkRows(codCeg);
  const ugs = getUgsForPlant(codCeg);
  const typeOpts = getMaintenanceTypeOptions(codCeg);
  const classificacoes = (state.dados?.classificacoes_ons || []).filter((c) => c.aplica_uhe);

  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 13;
    td.textContent = bulkState.tipoFiltro
      ? `Nenhuma linha do tipo "${bulkState.tipoFiltro}" na tabela. Clique em "+ Adicionar Linha", "Carregar Plano da Usina" ou "Importar Excel".`
      : 'Tabela vazia para esta usina. Clique em "+ Adicionar Linha", "Carregar Plano da Usina", "Importar Excel" ou "Colar do Excel / CSV".';
    tr.append(td);
    tbody.replaceChildren(tr);
    updateBulkSummary();
    return;
  }

  const trList = rows.map((row, index) => {
    const tr = document.createElement('tr');
    const markTouched = () => {
      row._isDefaultPlaceholder = false;
      bulkState.touchedCegs.add(codCeg);
      setBulkFeedback('');
      updateBulkRowImpactCell(tr, row, codCeg);
      updateBulkSummary();
    };

    const tdIdx = document.createElement('td');
    tdIdx.textContent = String(index + 1);
    tr.append(tdIdx);

    // UG select
    const tdUg = document.createElement('td');
    const selUg = document.createElement('select');
    selUg.className = 'bulk-ug';
    selUg.setAttribute('aria-label', `UG linha ${index + 1}`);
    ugs.forEach((g) => selUg.append(new Option(`UG${String(g.ug).padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`, String(g.ug))));
    selUg.append(new Option('Todas as UGs', 'ALL'));
    const validUgValues = new Set([...ugs.map((g) => String(g.ug)), 'ALL']);
    if (!validUgValues.has(String(row.ug))) {
      row.ug = ugs[0] ? String(ugs[0].ug) : 'ALL';
    }
    selUg.value = String(row.ug);
    selUg.addEventListener('change', () => {
      row.ug = selUg.value;
      markTouched();
    });
    tdUg.append(selUg);
    tr.append(tdUg);

    // Tipo de Manutenção select
    const tdTipo = document.createElement('td');
    const selTipo = document.createElement('select');
    selTipo.className = 'bulk-tipo';
    selTipo.setAttribute('aria-label', `Tipo de manutenção linha ${index + 1}`);
    selTipo.append(new Option('—', ''));
    const rowTipo = String(row.tipo_codigo || '').trim().toUpperCase();
    const seenTypes = new Set();
    typeOpts.forEach((t) => {
      selTipo.append(new Option(t.code, t.code));
      seenTypes.add(t.code);
    });
    if (rowTipo && !seenTypes.has(rowTipo)) {
      selTipo.append(new Option(rowTipo, rowTipo));
    }
    selTipo.value = rowTipo;
    selTipo.addEventListener('change', () => {
      row.tipo_codigo = selTipo.value;
      markTouched();
    });
    tdTipo.append(selTipo);
    tr.append(tdTipo);

    // Parâmetro ONS
    const tdCampo = document.createElement('td');
    const selCampo = document.createElement('select');
    selCampo.className = 'bulk-campo';
    selCampo.setAttribute('aria-label', `Parâmetro ONS linha ${index + 1}`);
    [
      ['HDP', 'HDP — Prog.'],
      ['HDF', 'HDF — Forçada'],
      ['HEDP', 'HEDP — Restr. P'],
      ['HEDF', 'HEDF — Restr. F']
    ].forEach(([val, lbl]) => selCampo.append(new Option(lbl, val)));
    selCampo.value = row.campo_impacto || 'HDP';
    selCampo.addEventListener('change', () => {
      row.campo_impacto = selCampo.value;
      markTouched();
    });
    tdCampo.append(selCampo);
    tr.append(tdCampo);

    // Data Inicial
    const tdIni = document.createElement('td');
    const inpIni = document.createElement('input');
    inpIni.type = 'date';
    inpIni.className = 'bulk-date';
    inpIni.value = row.data_inicio || '';
    inpIni.setAttribute('aria-label', `Data inicial linha ${index + 1}`);
    inpIni.addEventListener('change', () => {
      row.data_inicio = inpIni.value;
      if (row.data_fim && row.data_inicio && row.data_fim < row.data_inicio) {
        row.data_fim = row.data_inicio;
        inpFim.value = row.data_fim;
      }
      markTouched();
    });
    tdIni.append(inpIni);
    tr.append(tdIni);

    // Data Final
    const tdFim = document.createElement('td');
    const inpFim = document.createElement('input');
    inpFim.type = 'date';
    inpFim.className = 'bulk-date';
    inpFim.value = row.data_fim || '';
    inpFim.setAttribute('aria-label', `Data final linha ${index + 1}`);
    inpFim.addEventListener('change', () => {
      row.data_fim = inpFim.value;
      markTouched();
    });
    tdFim.append(inpFim);
    tr.append(tdFim);

    // Classificador ONS
    const tdCls = document.createElement('td');
    const selCls = document.createElement('select');
    selCls.className = 'bulk-cls';
    selCls.setAttribute('aria-label', `Classificador ONS linha ${index + 1}`);
    classificacoes.forEach((c) => selCls.append(new Option(`${c.codigo} — ${c.nome}`, c.codigo)));
    selCls.value = classificacoes.some((c) => c.codigo === row.classificacao) ? row.classificacao : 'GUM';
    row.classificacao = selCls.value;
    selCls.addEventListener('change', () => {
      row.classificacao = selCls.value;
      markTouched();
    });
    tdCls.append(selCls);
    tr.append(tdCls);

    // Horas Brutas
    const tdBruto = document.createElement('td');
    const inpBruto = document.createElement('input');
    inpBruto.type = 'number';
    inpBruto.step = '0.5';
    inpBruto.min = '0';
    inpBruto.placeholder = 'Auto';
    inpBruto.className = 'bulk-num';
    inpBruto.value = row.horas_brutas ?? '';
    inpBruto.setAttribute('aria-label', `Horas brutas linha ${index + 1}`);
    inpBruto.addEventListener('input', () => {
      row.horas_brutas = inpBruto.value;
      markTouched();
    });
    tdBruto.append(inpBruto);
    tr.append(tdBruto);

    // Expurgo (h)
    const tdExp = document.createElement('td');
    const inpExp = document.createElement('input');
    inpExp.type = 'number';
    inpExp.step = '0.5';
    inpExp.min = '0';
    inpExp.className = 'bulk-num';
    inpExp.value = String(row.expurgo_horas ?? 0);
    inpExp.setAttribute('aria-label', `Expurgo linha ${index + 1}`);
    inpExp.addEventListener('input', () => {
      row.expurgo_horas = inpExp.value === '' ? 0 : Number(inpExp.value);
      markTouched();
    });
    tdExp.append(inpExp);
    tr.append(tdExp);

    // Retorno Diário
    const tdRet = document.createElement('td');
    tdRet.className = 'bulk-ret-cell';
    const chkRet = document.createElement('input');
    chkRet.type = 'checkbox';
    chkRet.checked = Boolean(row.retorno_diario);
    chkRet.setAttribute('aria-label', `Retorno diário linha ${index + 1}`);
    chkRet.addEventListener('change', () => {
      row.retorno_diario = chkRet.checked;
      markTouched();
    });
    tdRet.append(chkRet);
    tr.append(tdRet);

    // Descrição (opcional)
    const tdDesc = document.createElement('td');
    const inpDesc = document.createElement('input');
    inpDesc.type = 'text';
    inpDesc.maxLength = 200;
    inpDesc.placeholder = 'Opcional';
    inpDesc.className = 'bulk-desc';
    inpDesc.value = row.descricao || '';
    inpDesc.setAttribute('aria-label', `Descrição linha ${index + 1}`);
    inpDesc.addEventListener('input', () => {
      row.descricao = inpDesc.value;
      row._isDefaultPlaceholder = false;
      bulkState.touchedCegs.add(codCeg);
    });
    tdDesc.append(inpDesc);
    tr.append(tdDesc);

    // Líquido (preview)
    const tdImpact = document.createElement('td');
    tdImpact.className = 'bulk-impact-cell';
    tr.append(tdImpact);
    updateBulkRowImpactCell(tr, row, codCeg);

    // Ações (Duplicar / Remover)
    const tdAct = document.createElement('td');
    const actWrap = document.createElement('div');
    actWrap.className = 'sim-bulk-row-actions';

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'sim-btn-mini';
    dupBtn.textContent = 'Duplicar';
    dupBtn.title = 'Duplicar esta linha logo abaixo';
    dupBtn.addEventListener('click', () => {
      row._isDefaultPlaceholder = false;
      const copy = createDefaultBulkRow(codCeg, row);
      const realIndex = allRows.indexOf(row);
      if (realIndex >= 0) allRows.splice(realIndex + 1, 0, copy);
      else allRows.push(copy);
      bulkState.touchedCegs.add(codCeg);
      setBulkFeedback('');
      renderBulkTable();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'sim-btn-mini sim-btn-danger';
    delBtn.textContent = '✕';
    delBtn.title = 'Remover linha';
    delBtn.addEventListener('click', () => {
      const realIndex = allRows.indexOf(row);
      if (realIndex >= 0) allRows.splice(realIndex, 1);
      bulkState.touchedCegs.add(codCeg);
      setBulkFeedback('');
      renderBulkTable();
    });

    actWrap.append(dupBtn, delBtn);
    tdAct.append(actWrap);
    tr.append(tdAct);

    return tr;
  });

  tbody.replaceChildren(...trList);
  updateBulkSummary();
}

function loadBulkPlant(codCeg) {
  if (!codCeg) return;
  bulkState.ceg = codCeg;
  const sel = document.querySelector('#bulk-usina');
  if (sel) sel.value = codCeg;
  setBulkFeedback('');
  populateBulkTypeFilter(codCeg);
  renderBulkPlantMeta(codCeg);
  renderBulkTable();
}

function openBulkEventsModal() {
  if (!state.dados?.usinas?.length) return;
  bulkState.draftsByCeg = new Map();
  bulkState.touchedCegs = new Set();
  bulkState.tipoFiltro = '';

  const sel = document.querySelector('#bulk-usina');
  sel.replaceChildren(
    ...state.dados.usinas.map((u) => new Option(`${u.usina} (${u.sigla})`, u.cod_ceg))
  );
  const initialCeg = state.ceg || state.dados.usinas[0].cod_ceg;
  document.querySelector('#bulk-paste-box').hidden = true;
  document.querySelector('#bulk-paste-input').value = '';
  loadBulkPlant(initialCeg);
  document.querySelector('#modal-bulk-events').showModal();
}

function parseFlexibleDate(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  }
  return '';
}

function parseFlexibleNumber(raw) {
  const s = String(raw || '').trim().replace(/\s/g, '');
  if (!s) return null;
  const normalized = s.includes(',') && s.includes('.')
    ? s.replace(/\./g, '').replace(',', '.')
    : s.replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function parsePastedBulkRows(text, codCeg) {
  const ugs = getUgsForPlant(codCeg);
  const validUgSet = new Set(ugs.map((g) => String(g.ug)));
  const validClsSet = new Set((state.dados?.classificacoes_ons || []).filter((c) => c.aplica_uhe).map((c) => c.codigo));
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const imported = [];
  const errors = [];

  lines.forEach((line, idx) => {
    const sep = line.includes('\t') ? '\t' : (line.includes(';') ? ';' : ',');
    const cols = line.split(sep).map((c) => c.trim());
    if (idx === 0 && /^(ug|unidade)/i.test(cols[0]) && /(in[ií]cio|data)/i.test(cols[1] || '')) {
      return;
    }
    const ugRaw = String(cols[0] || '').trim().toUpperCase();
    let ugVal = '';
    if (/^(ALL|TODAS?|TODAS\s+UGS?)$/i.test(ugRaw)) {
      ugVal = 'ALL';
    } else {
      const m = ugRaw.match(/(\d+)/);
      if (m && validUgSet.has(String(Number(m[1])))) {
        ugVal = String(Number(m[1]));
      }
    }
    if (!ugVal) {
      errors.push(`Linha ${idx + 1}: UG "${cols[0] || ''}" não encontrada nesta usina.`);
      return;
    }

    const dIni = parseFlexibleDate(cols[1]);
    const dFim = parseFlexibleDate(cols[2] || cols[1]);
    if (!dIni || !dFim) {
      errors.push(`Linha ${idx + 1}: datas inválidas ("${cols[1] || ''}" / "${cols[2] || ''}").`);
      return;
    }

    const campoRaw = String(cols[3] || 'HDP').trim().toUpperCase();
    const campo = ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(campoRaw) ? campoRaw : 'HDP';
    const clsRaw = String(cols[4] || 'GUM').trim().toUpperCase();
    const cls = validClsSet.has(clsRaw) ? clsRaw : 'GUM';
    const brutoNum = parseFlexibleNumber(cols[5]);
    const expNum = parseFlexibleNumber(cols[6]);
    const retRaw = String(cols[7] || '').trim().toLowerCase();
    const retorno = ['sim', 's', 'true', '1', '12h', 'x'].includes(retRaw);
    const descricao = cols.slice(8).join(' ').trim().slice(0, 200);

    imported.push({
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: ugVal,
      campo_impacto: campo,
      data_inicio: dIni,
      data_fim: dFim,
      classificacao: cls,
      horas_brutas: brutoNum != null && brutoNum > 0 ? String(brutoNum) : '',
      expurgo_horas: expNum != null && expNum >= 0 ? expNum : 0,
      retorno_diario: retorno,
      descricao
    });
  });

  return { imported, errors };
}

function importPlanIntoBulk() {
  const codCeg = bulkState.ceg;
  if (!codCeg) return;
  const planEvents = getOfficialPlanEventsForPlant(codCeg);
  if (!planEvents.length) {
    setBulkFeedback('Nenhuma manutenção oficial encontrada no horizonte para esta usina.', 'error');
    return;
  }
  const rows = getBulkRows(codCeg);
  if (rows.length === 1 && rows[0]._isDefaultPlaceholder) {
    rows.length = 0;
  }
  const existingKeys = new Set(rows.map((r) => `${r.ug}|${r.data_inicio}|${r.data_fim}|${r.descricao}`));
  let added = 0;
  for (const ev of planEvents) {
    const row = {
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: String(ev.numero_ug),
      tipo_codigo: String(ev.tipo_manut || '').trim().toUpperCase(),
      campo_impacto: 'HDP',
      data_inicio: String(ev.data_inicio).slice(0, 10),
      data_fim: String(ev.data_fim).slice(0, 10),
      classificacao: ev.classificador || 'GUM',
      horas_brutas: '',
      expurgo_horas: Number(ev.expurgo_planilha_horas) || 0,
      retorno_diario: Boolean(ev.retorno_diario),
      descricao: (ev.descricao_breve || ev.descricao_completa || '').slice(0, 200)
    };
    const key = `${row.ug}|${row.data_inicio}|${row.data_fim}|${row.descricao}`;
    if (!existingKeys.has(key)) {
      rows.push(row);
      existingKeys.add(key);
      added += 1;
    }
  }
  bulkState.touchedCegs.add(codCeg);
  renderBulkTable();
  setBulkFeedback(
    added > 0
      ? `${added} manutenção(ões) do plano oficial carregada(s) na tabela.`
      : 'Todas as manutenções do plano oficial já estão presentes na tabela.',
    'success'
  );
}

/** Monta e exporta em Excel (.xlsx) a lista completa de manutenções do plano oficial + cenário simulado no horizonte. */
async function exportCombinedMaintenancesExcel() {
  if (!state.dados || !state.ceg) return;
  const usina = getSelectedUsina();
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const [maxY, maxM] = mesMax.split('-').map(Number);
  const lastDay = new Date(Date.UTC(maxY, maxM, 0)).getUTCDate();
  const horizonStart = `${mesMin}-01`;
  const horizonEnd = `${mesMax}-${String(lastDay).padStart(2, '0')}`;
  const ugsValidos = new Set(getSelectedUgs().map((g) => Number(g.ug)));
  const activeRules = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);

  const combined = [];

  if (state.incluirPlano) {
    for (const ev of (state.dados.manutencoes_eventos || [])) {
      if (ev.cod_ceg !== state.ceg || ev.ativa_no_plano === false) continue;
      const ugNum = Number(ev.numero_ug);
      if (!ugsValidos.has(ugNum)) continue;

      const evIni = String(ev.data_inicio || '').slice(0, 10);
      const evFim = String(ev.data_fim || evIni).slice(0, 10);
      if (!evIni || evFim < horizonStart || evIni > horizonEnd) continue;

      const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
      const estagio = String(ev.estagio || '').trim().toLowerCase();
      const isTerminal = estagio === 'executado' || estagio === 'cancelado';
      const excluded = MPP_ONLY_TYPES.has(tipo) && !isTerminal && activeRules.some((rule) => {
        if (!Array.isArray(rule.tipos) || !rule.tipos.includes(tipo)) return false;
        if (!Array.isArray(rule.ugs) || !rule.ugs.length || !rule.ugs.includes(ugNum)) return false;
        return evIni <= rule.fim && evFim >= rule.inicio;
      });
      if (excluded) continue;

      combined.push({
        ug: ugNum,
        tipo_codigo: tipo || 'OUTROS',
        campo_impacto: 'HDP',
        data_inicio: evIni,
        data_fim: evFim,
        classificacao: ev.classificador || 'GUM',
        horas_brutas: Number(ev.horas_brutas) || undefined,
        expurgo_horas: state.aplicarExpurgos ? (Number(ev.expurgo_horas) || 0) : 0,
        retorno_diario: Boolean(ev.retorno_diario),
        descricao: ev.descricao_completa || ev.descricao_breve || tipo || '',
        origem: 'Plano Oficial'
      });
    }
  }

  for (const ev of (state.eventosSimulados || [])) {
    if (ev.cod_ceg && ev.cod_ceg !== state.ceg) continue;
    const evIni = String(ev.data_inicio || '').slice(0, 10);
    const evFim = String(ev.data_fim || evIni).slice(0, 10);
    if (!evIni || evFim < horizonStart || evIni > horizonEnd) continue;
    const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    combined.push({
      ug: ev.ug === 'ALL' ? 'ALL' : Number(ev.ug),
      tipo_codigo: String(ev.tipo_codigo || ev.campo_impacto || 'HDP').trim().toUpperCase(),
      campo_impacto: ev.campo_impacto || 'HDP',
      data_inicio: evIni,
      data_fim: evFim,
      classificacao: ev.classificacao || 'GUM',
      horas_brutas: preview.horas_brutas,
      expurgo_horas: state.aplicarExpurgos ? (preview.expurgo_horas || 0) : 0,
      retorno_diario: Boolean(ev.retorno_diario),
      descricao: ev.descricao || ev.tipo_codigo || '',
      origem: ev.auto_generated ? 'Simulado (Auto MPP)' : 'Simulado'
    });
  }

  combined.sort((a, b) => {
    const cmpDate = String(a.data_inicio || '').localeCompare(String(b.data_inicio || ''));
    if (cmpDate !== 0) return cmpDate;
    const ugA = a.ug === 'ALL' ? 0 : Number(a.ug) || 0;
    const ugB = b.ug === 'ALL' ? 0 : Number(b.ug) || 0;
    if (ugA !== ugB) return ugA - ugB;
    return String(a.tipo_codigo || '').localeCompare(String(b.tipo_codigo || ''));
  });

  if (!combined.length) {
    showBanner('Nenhuma manutenção encontrada no plano oficial ou no cenário simulado para o horizonte atual.', true);
    return;
  }

  const btn = document.querySelector('#btn-export-combined-excel');
  if (btn) btn.disabled = true;
  const scenarioLabel = state.cenarioAtivo?.nome ? ` · Cenário: ${state.cenarioAtivo.nome}` : '';
  const subtitle = `UHE ${usina?.usina || state.ceg} · Horizonte ${fmtMes(mesMin)} a ${fmtMes(mesMax)} (${state.incluirPlano ? 'Plano Oficial + Simulado' : 'Somente Simulado'})${scenarioLabel}`;

  try {
    const response = await fetch('/api/fid-simulator/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: state.ceg,
        includeOrigin: true,
        subtitle,
        events: combined
      })
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Falha HTTP ${response.status} ao exportar Excel.`);
    }
    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="([^"]+)"/i);
    const filename = fnMatch ? fnMatch[1] : 'Manutencoes_Completas_FID.xlsx';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showBanner(`Planilha "${filename}" exportada com ${combined.length} manutenção(ões) (Plano Oficial + Cenário Simulado).`, false);
  } catch (err) {
    showBanner(err.message || 'Erro ao exportar tabela completa de manutenções.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function exportBulkExcel() {
  if (!bulkState.ceg) return;
  const rows = getVisibleBulkRows(bulkState.ceg).filter((r) => !r._isDefaultPlaceholder);
  setBulkFeedback('Gerando planilha Excel (.xlsx) com seletores...', '');
  try {
    const response = await fetch('/api/fid-simulator/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: bulkState.ceg,
        tipoFiltro: bulkState.tipoFiltro || '',
        events: rows.map((r) => ({
          ug: r.ug,
          tipo_codigo: r.tipo_codigo || bulkState.tipoFiltro || '',
          campo_impacto: r.campo_impacto || 'HDP',
          data_inicio: r.data_inicio,
          data_fim: r.data_fim,
          classificacao: r.classificacao || 'GUM',
          horas_brutas: r.horas_brutas,
          expurgo_horas: Number(r.expurgo_horas) || 0,
          retorno_diario: Boolean(r.retorno_diario),
          descricao: r.descricao || ''
        }))
      })
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Falha HTTP ${response.status} ao exportar Excel.`);
    }
    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="([^"]+)"/i);
    const filename = fnMatch ? fnMatch[1] : 'Catalogo_Manutencoes_FID.xlsx';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setBulkFeedback(`Planilha "${filename}" exportada (${rows.length} linha(s) + linhas modelo com seletores).`, 'success');
  } catch (err) {
    setBulkFeedback(err.message || 'Erro ao exportar Excel.', 'error');
  }
}

async function importBulkExcel(file) {
  if (!file || !bulkState.ceg) return;
  if (file.size > 5 * 1024 * 1024) {
    setBulkFeedback('A planilha excede o limite de 5 MB permitido para importação.', 'error');
    return;
  }
  setBulkFeedback(`Lendo planilha "${file.name}"...`, '');
  try {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const fileBase64 = btoa(binary);
    const res = await sendJson('/api/fid-simulator/import-excel', 'POST', {
      cod_ceg: bulkState.ceg,
      fileBase64
    });
    const imported = (res.items || []).map((item) => ({
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: String(item.ug || 'ALL'),
      tipo_codigo: String(item.tipo_codigo || bulkState.tipoFiltro || '').trim().toUpperCase(),
      campo_impacto: item.campo_impacto || 'HDP',
      data_inicio: item.data_inicio,
      data_fim: item.data_fim,
      classificacao: item.classificacao || 'GUM',
      horas_brutas: item.horas_brutas ?? '',
      expurgo_horas: Number(item.expurgo_horas) || 0,
      retorno_diario: Boolean(item.retorno_diario),
      descricao: item.descricao || ''
    }));

    if (imported.length) {
      const rows = getBulkRows(bulkState.ceg);
      if (rows.length === 1 && rows[0]._isDefaultPlaceholder) rows.length = 0;
      rows.push(...imported);
      bulkState.touchedCegs.add(bulkState.ceg);
      // Se o filtro de tipo atual ocultaria as linhas importadas, limpa o filtro para mostrar tudo
      if (bulkState.tipoFiltro && !imported.some((r) => r.tipo_codigo === bulkState.tipoFiltro)) {
        bulkState.tipoFiltro = '';
        const tipoSel = document.querySelector('#bulk-tipo-filtro');
        if (tipoSel) tipoSel.value = '';
        renderBulkPlantMeta(bulkState.ceg);
      }
      renderBulkTable();
    }

    const warnings = res.warnings || [];
    if (warnings.length) {
      setBulkFeedback(
        `${imported.length} linha(s) importada(s). Avisos: ${warnings.slice(0, 3).join(' ')}${warnings.length > 3 ? ` (+${warnings.length - 3})` : ''}`,
        imported.length ? '' : 'error'
      );
    } else if (imported.length) {
      setBulkFeedback(`${imported.length} linha(s) importada(s) de "${file.name}" com sucesso.`, 'success');
    } else {
      setBulkFeedback('Nenhuma linha válida encontrada na planilha.', 'error');
    }
  } catch (err) {
    setBulkFeedback(err.message || 'Erro ao importar planilha Excel.', 'error');
  }
}

function applyBulkEvents({ openSaveAfter = false } = {}) {
  const targetCegs = new Set(bulkState.touchedCegs);
  if (bulkState.ceg) {
    const curRows = getBulkRows(bulkState.ceg);
    const hasNonPlaceholder = curRows.some((r) => !r._isDefaultPlaceholder);
    if (hasNonPlaceholder) targetCegs.add(bulkState.ceg);
  }

  const validatedByCeg = new Map();
  for (const ceg of targetCegs) {
    const rows = (bulkState.draftsByCeg.get(ceg) || []).filter((r) => !r._isDefaultPlaceholder);
    const events = [];
    for (let i = 0; i < rows.length; i += 1) {
      const check = evaluateBulkRow(rows[i], ceg);
      if (!check.ok) {
        if (bulkState.ceg !== ceg) loadBulkPlant(ceg);
        const usina = getUsinaByCeg(ceg);
        setBulkFeedback(`${usina?.usina || ceg} · Linha #${i + 1}: ${check.error}`, 'error');
        return;
      }
      events.push(check.ev);
    }
    validatedByCeg.set(ceg, events);
  }

  for (const [ceg, events] of validatedByCeg.entries()) {
    state.eventosSimulados = [
      ...state.eventosSimulados.filter((ev) => (ev.cod_ceg ? ev.cod_ceg !== ceg : ceg !== state.ceg)),
      ...events
    ];
  }

  document.querySelector('#modal-bulk-events').close();

  if (bulkState.ceg && bulkState.ceg !== state.ceg) {
    const nextUsina = getUsinaByCeg(bulkState.ceg);
    if (state.polo && nextUsina?.polo !== state.polo) {
      state.polo = '';
      document.querySelector('#sim-polo').value = '';
    }
    if (state.cenarioAtivo && state.cenarioAtivo.cod_ceg && state.cenarioAtivo.cod_ceg !== bulkState.ceg) {
      state.cenarioAtivo = null;
    }
    state.ceg = bulkState.ceg;
    populatePlantSelects();
  } else {
    recalculateAndRender();
  }

  if (openSaveAfter) {
    document.querySelector('#sc-nome').value = state.cenarioAtivo?.nome || '';
    document.querySelector('#sc-descricao').value = state.cenarioAtivo?.descricao || '';
    document.querySelector('#sc-save-feedback').textContent = '';
    document.querySelector('#modal-save-scenario').showModal();
  }
}

async function refreshScenarioCount() {
  try {
    const res = await getJson('/api/fid-simulator/scenarios');
    state.cenariosCount = Number(res.total ?? res.items?.length ?? 0);
    document.querySelector('#sim-scenarios-badge').textContent = String(state.cenariosCount);
  } catch {
    document.querySelector('#sim-scenarios-badge').textContent = '0';
  }
}

async function openScenariosModal() {
  const dialog = document.querySelector('#modal-load-scenarios');
  const statusEl = document.querySelector('#sc-list-status');
  const tbody = document.querySelector('#sc-list-body');
  statusEl.className = 'sim-feedback';
  statusEl.textContent = 'Carregando cenários salvos...';
  tbody.replaceChildren();
  dialog.showModal();
  try {
    const res = await getJson('/api/fid-simulator/scenarios');
    const items = res.items || [];
    state.cenariosCount = items.length;
    document.querySelector('#sim-scenarios-badge').textContent = String(items.length);
    statusEl.textContent = items.length ? `${items.length} cenário(s) encontrado(s).` : 'Nenhum cenário salvo ainda.';
    const rows = items.map((sc) => {
      const tr = document.createElement('tr');
      const usina = state.dados.usinas.find((u) => u.cod_ceg === sc.cod_ceg || u.plantId === sc.plantId);
      [
        sc.nome,
        usina ? usina.usina : 'Portfólio',
        `${sc.horizonte_meses} m`,
        String(sc.eventos?.length || 0),
        sc.alterado_por || sc.criado_por || '—'
      ].forEach((val) => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.append(td);
      });
      const tdAct = document.createElement('td');
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'sim-btn-mini';
      loadBtn.textContent = 'Carregar';
      loadBtn.addEventListener('click', () => {
        loadScenarioIntoState(sc);
        dialog.close();
      });
      tdAct.append(loadBtn);
      const canDeleteScenario = state.canSaveScenario && (!sc.plantId || canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', sc.plantId, 'SIMULADOR_FID'));
      if (canDeleteScenario) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'sim-btn-mini sim-btn-danger';
        delBtn.style.marginLeft = '6px';
        delBtn.textContent = 'Excluir';
        delBtn.addEventListener('click', async () => {
          try {
            await sendJson(`/api/fid-simulator/scenarios/${sc.id}`, 'DELETE');
            await openScenariosModal();
          } catch (err) {
            statusEl.className = 'sim-feedback is-error';
            statusEl.textContent = err.message;
          }
        });
        tdAct.append(delBtn);
      }
      tr.append(tdAct);
      return tr;
    });
    tbody.replaceChildren(...rows);
  } catch (err) {
    statusEl.className = 'sim-feedback is-error';
    statusEl.textContent = err.message;
  }
}

function loadScenarioIntoState(sc) {
  state.cenarioAtivo = sc;
  if (sc.cod_ceg && state.dados.usinas.some((u) => u.cod_ceg === sc.cod_ceg)) {
    state.polo = '';
    document.querySelector('#sim-polo').value = '';
    state.ceg = sc.cod_ceg;
    populatePlantSelects();
  }
  state.horizonte = Math.max(1, Number(sc.horizonte_meses) || 24);
  document.querySelector('#sim-horizonte').value = String(state.horizonte);
  if (sc.config?.idRefPct) {
    state.idRefPct = Number(sc.config.idRefPct);
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
  }
  if (sc.config?.incluirPlano !== undefined) {
    state.incluirPlano = Boolean(sc.config.incluirPlano);
    document.querySelector('#sim-incluir-plano').checked = state.incluirPlano;
  }
  if (sc.config?.aplicarExpurgos !== undefined) {
    state.aplicarExpurgos = Boolean(sc.config.aplicarExpurgos);
    document.querySelector('#sim-aplicar-expurgos').checked = state.aplicarExpurgos;
  }
  state.edicoesManuais = sc.config?.edicoesManuais && typeof sc.config.edicoesManuais === 'object'
    ? JSON.parse(JSON.stringify(sc.config.edicoesManuais))
    : {};
  state.mppExclusoes = Array.isArray(sc.config?.mppExclusoes)
    ? JSON.parse(JSON.stringify(sc.config.mppExclusoes))
    : [];
  state.eventosSimulados = (sc.eventos || []).map((ev, i) => {
    const cls = ev.classificacao || 'GUM';
    const clsInfo = (state.dados?.classificacoes_ons || []).find((c) => c.codigo === cls);
    const expHoras = Math.max(0, Number(ev.expurgo_horas) || 0);
    return {
      _uid: `sc-${sc.id}-${i}`,
      cod_ceg: ev.cod_ceg || sc.cod_ceg || state.ceg,
      ug: ev.ug != null ? String(ev.ug) : 'ALL',
      tipo_codigo: String(ev.tipo_codigo || '').trim().toUpperCase(),
      campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto || ev.tipo)
        ? (ev.campo_impacto || ev.tipo)
        : 'HDP',
      data_inicio: ev.inicio || `${ev.mes_referencia || moverMes(state.dados.mes_base, 1)}-01`,
      data_fim: ev.termino || `${ev.mes_referencia || moverMes(state.dados.mes_base, 1)}-05`,
      classificacao: cls,
      retorno_diario: Boolean(ev.retorno_diario),
      horas_brutas: Number(ev.horas_brutas ?? ev.horas) || undefined,
      expurgada: Boolean(ev.expurgada || expHoras > 0 || clsInfo?.expurgo_integral),
      expurgo_horas: expHoras > 0 ? expHoras : (clsInfo?.expurgo_integral ? 999999 : 0),
      destino_expurgo: ev.destino_expurgo || clsInfo?.destino_expurgo || 'HRD',
      descricao: ev.descricao || '',
      auto_generated: String(ev.estagio || '').trim() === 'Auto (MPP)'
    };
  });
  setActiveScenarioSubtitle(sc.nome);
  populateEditMonthSelect();
  recalculateAndRender();
}

function openCommitModal() {
  const dialog = document.querySelector('#modal-commit-planning');
  const typeSelect = document.querySelector('#commit-type-id');
  const tbody = document.querySelector('#commit-events-body');
  const feedback = document.querySelector('#commit-feedback');
  feedback.textContent = '';
  feedback.className = 'sim-feedback';

  const tipos = state.dados?.tipos_manutencao || [];
  typeSelect.replaceChildren(...tipos.map((t) => new Option(`${t.code} — ${t.name}`, String(t.id))));

  const ugs = getSelectedUgs();
  const events = state.eventosSimulados.filter((ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && ev.ug !== 'ALL');
  if (!events.length) {
    feedback.className = 'sim-feedback is-error';
    feedback.textContent = 'Selecione eventos vinculados a uma UG específica para gravar em PLAN_MANUTENCAO.';
  }

  const rows = events.map((ev, idx) => {
    const tr = document.createElement('tr');
    const matchedUg = ugs.find((g) => String(g.ug) === String(ev.ug));
    const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    const tdChk = document.createElement('td');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(matchedUg?.unitId);
    chk.disabled = !matchedUg?.unitId;
    chk.dataset.eventIndex = String(idx);
    tdChk.append(chk);
    tr.append(tdChk);
    [
      matchedUg ? `${matchedUg.unitName}${matchedUg.unitId ? '' : ' (sem ID SQL)'}` : `UG${ev.ug}`,
      fmtDia(ev.data_inicio),
      fmtDia(ev.data_fim),
      ev.classificacao || 'GUM',
      fmtNum(preview.expurgo_horas, 1),
      ev.retorno_diario ? 'Sim (12h)' : 'Não (24h)',
      ev.descricao || 'Manutenção simulada'
    ].forEach((val) => {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
  dialog.showModal();
}

function computePlanHorizonInfo(dados) {
  const base = dados?.mes_base ? mesDe(dados.mes_base) : null;
  if (!base || !/^\d{4}-\d{2}$/.test(base)) {
    return { planHorizonte: null, maxPlanYear: null };
  }
  const [baseYear, baseMonth] = base.split('-').map(Number);
  let maxYear = null;

  for (const ev of (dados.manutencoes_eventos || [])) {
    if (ev.ativa_no_plano === false) continue;
    const endYear = Number(String(ev.data_fim || ev.data_inicio || '').slice(0, 4));
    if (Number.isInteger(endYear) && (maxYear === null || endYear > maxYear)) maxYear = endYear;
  }
  for (const m of (dados.manutencoes_mensal || [])) {
    const y = Number(String(m.mes || '').slice(0, 4));
    if (Number.isInteger(y) && (maxYear === null || y > maxYear)) maxYear = y;
  }

  if (maxYear === null) return { planHorizonte: null, maxPlanYear: null };
  const monthsUntilEndOfMaxYear = Math.max(1, (maxYear - baseYear) * 12 + (12 - baseMonth));
  return { planHorizonte: monthsUntilEndOfMaxYear, maxPlanYear: maxYear };
}

async function loadData(prefetched = null) {
  if (!prefetched) showBanner('Carregando base regulatória ONS e planejamento...');
  const dados = prefetched || await getJson('/api/fid-simulator/data');
  state.dados = dados;
  const { planHorizonte, maxPlanYear } = computePlanHorizonInfo(dados);
  state.maxHorizonte = planHorizonte;
  state.maxPlanYear = maxPlanYear;
  const horizInput = document.querySelector('#sim-horizonte');
  if (horizInput) {
    horizInput.removeAttribute('max');
    const titleText = maxPlanYear
      ? `Horizonte da projeção em meses (sem limite; plano oficial até 12/${maxPlanYear} = ${planHorizonte} meses)`
      : 'Horizonte da projeção em meses (sem limite)';
    horizInput.title = titleText;
    const horizLabel = horizInput.closest('label')?.querySelector('span');
    if (horizLabel) horizLabel.title = titleText;
  }
  document.querySelector('#sim-ons-base').textContent = dados.mes_base || '—';
  const conc = dados.conciliacao_resumo;
  document.querySelector('#sim-conc-badge').textContent = conc
    ? `Conciliação ONS: ${conc.ok}/${conc.total} OK (${conc.mes})`
    : 'Base ONS';
  showBanner(dados.sql_aviso || '', false);

  const clsSel = document.querySelector('#ev-classificacao');
  clsSel.replaceChildren(
    ...(dados.classificacoes_ons || [])
      .filter((c) => c.aplica_uhe)
      .map((c) => new Option(`${c.codigo} — ${c.nome}`, c.codigo))
  );
  populatePoloAndPlantSelects();
  void refreshScenarioCount();
}

function bindEvents() {
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));

  const navToggle = document.querySelector('#sim-nav-toggle');
  const sidebarFilters = document.querySelector('#sim-sidebar-filters');
  const isCompactRail = () => window.innerWidth > 720 && window.innerWidth <= 1080;
  const setFiltersOpen = (open) => {
    sidebarFilters.hidden = !open;
    navToggle.setAttribute('aria-expanded', String(open));
    if (open && isCompactRail()) {
      const rect = navToggle.getBoundingClientRect();
      const maxTop = Math.max(12, window.innerHeight - 330);
      sidebarFilters.style.setProperty('--sim-filters-top', `${Math.min(Math.round(rect.top), maxTop)}px`);
    }
  };
  if (isCompactRail()) setFiltersOpen(false);
  navToggle.addEventListener('click', (e) => {
    e.preventDefault();
    setFiltersOpen(sidebarFilters.hidden);
  });
  document.addEventListener('click', (e) => {
    if (!isCompactRail() || sidebarFilters.hidden) return;
    if (!sidebarFilters.contains(e.target) && !navToggle.contains(e.target)) {
      setFiltersOpen(false);
    }
  });

  document.querySelector('#sim-refresh').addEventListener('click', () => void loadData());
  document.querySelector('#sim-polo').addEventListener('change', (e) => {
    state.polo = e.target.value;
    populatePlantSelects();
  });
  document.querySelector('#sim-usina').addEventListener('change', (e) => {
    state.ceg = e.target.value;
    onPlantChanged();
  });
  document.querySelector('#sim-horizonte').addEventListener('change', (e) => {
    const val = Number(e.target.value);
    if (!Number.isInteger(val) || val < 1) {
      e.target.value = String(state.horizonte);
      return;
    }
    state.horizonte = val;
    populateEditMonthSelect();
    recalculateAndRender();
  });
  document.querySelector('#sim-id-ref').addEventListener('input', (e) => {
    state.idRefPct = Number(e.target.value);
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-reset-idref').addEventListener('click', () => {
    const usina = getSelectedUsina();
    if (!usina) return;
    state.idRefPct = Number((usina.id_referencia * 100).toFixed(4));
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-use-ref2028').addEventListener('click', () => {
    const usina = getSelectedUsina();
    if (!usina) return;
    const fx = (state.dados?.projecao_faixas || []).find((f) => f.faixa === usina.faixa);
    if (!fx?.id_proj_2028_pct) return;
    state.idRefPct = Number(fx.id_proj_2028_pct.toFixed(4));
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-load-plan').addEventListener('click', () => {
    state.incluirPlano = true;
    document.querySelector('#sim-incluir-plano').checked = true;
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.edicoesManuais = {};
    state.cenarioAtivo = null;
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });
  document.querySelector('#btn-zero-horizon').addEventListener('click', () => {
    state.incluirPlano = false;
    document.querySelector('#sim-incluir-plano').checked = false;
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.edicoesManuais = {};
    state.cenarioAtivo = null;
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });
  document.querySelector('#sim-incluir-plano').addEventListener('change', (e) => {
    state.incluirPlano = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#sim-aplicar-expurgos').addEventListener('change', (e) => {
    state.aplicarExpurgos = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#toggle-metrica-sim').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-metric]');
    if (!btn) return;
    state.metricaSim = btn.dataset.metric;
    document.querySelectorAll('#toggle-metrica-sim .sim-seg').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderCharts();
  });
  document.querySelector('#sim-edit-month').addEventListener('change', (e) => {
    state.mesEdicao = e.target.value;
    renderEditor();
  });
  document.querySelector('#btn-export-combined-excel')?.addEventListener('click', () => void exportCombinedMaintenancesExcel());
  document.querySelector('#btn-clear-month').addEventListener('click', () => {
    if (!state.mesEdicao) return;
    for (const ug of getSelectedUgs()) {
      state.edicoesManuais[`${state.mesEdicao}|${ug.ug}`] = null;
    }
    recalculateAndRender();
  });
  document.querySelector('#btn-export-csv').addEventListener('click', exportProjectionCsv);
  document.querySelector('#btn-clear-events').addEventListener('click', () => {
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.cenarioAtivo = null;
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });

  document.querySelector('#btn-open-mpp-scheduler')?.addEventListener('click', () => {
    const usina = getSelectedUsina();
    const base = state.dados?.mes_base || new Date().toISOString().slice(0, 7);
    const defaultStart = `${moverMes(base, 1)}-01`;
    const endYm = moverMes(base, Math.max(state.horizonte || 24, 60));
    const [ey, em] = endYm.split('-').map(Number);
    const lastDay = new Date(Date.UTC(ey, em, 0)).getUTCDate();
    const defaultEnd = `${endYm}-${String(lastDay).padStart(2, '0')}`;

    void openMppSchedulerModal({
      context: 'fid',
      activePlantId: usina?.plantId || null,
      defaultStart,
      defaultEnd,
      canEdit: state.canSaveScenario,
      canSavePlant: (plantId) => canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', plantId, 'SIMULADOR_FID'),
      onApplyToSimulator: ({ windowStart, windowEnd, tipos, mode, unitIds, events }) => {
        const plantCeg = state.ceg;
        const mppTipos = (tipos || []).map((t) => String(t).toUpperCase()).filter((t) => MPP_ONLY_TYPES.has(t));
        const selectedUnitIdSet = new Set((unitIds || []).map(Number));
        const ugsFromSelection = getSelectedUgs()
          .filter((g) => selectedUnitIdSet.has(Number(g.unitId)))
          .map((g) => Number(g.ug))
          .filter((n) => Number.isFinite(n));
        const ugNumbers = [...new Set([
          ...ugsFromSelection,
          ...events.map((e) => Number(e.numeroUg)).filter((n) => Number.isFinite(n))
        ])];

        if (mode === 'replace' && mppTipos.length && ugNumbers.length) {
          state.mppExclusoes = [
            ...state.mppExclusoes,
            { cod_ceg: plantCeg, ugs: ugNumbers, tipos: mppTipos, inicio: windowStart, fim: windowEnd }
          ];
          // Remove apenas MPPs selecionadas (MPP0/MPP1/MPP2) na janela; mantém MOD, MPAIE, C. PROG e demais eventos intactos.
          state.eventosSimulados = state.eventosSimulados.filter((ev) => {
            if (ev.cod_ceg && ev.cod_ceg !== plantCeg) return true;
            const tipo = String(ev.tipo_codigo || '').trim().toUpperCase();
            if (!MPP_ONLY_TYPES.has(tipo) || !mppTipos.includes(tipo)) return true;
            if (!ugNumbers.includes(Number(ev.ug))) return true;
            return ev.data_fim < windowStart || ev.data_inicio > windowEnd;
          });
        }

        const stamp = Date.now();
        const mapped = events
          .filter((ev) => ev.numeroUg != null)
          .map((ev, idx) => ({
            _uid: `mpp-${stamp}-${idx}`,
            cod_ceg: plantCeg,
            ug: String(ev.numeroUg),
            tipo_codigo: ev.tipo,
            campo_impacto: 'HDP',
            data_inicio: ev.start,
            data_fim: ev.end,
            classificacao: 'GUM',
            retorno_diario: false,
            horas_brutas: ev.horasBrutas,
            expurgada: false,
            expurgo_horas: 0,
            destino_expurgo: 'HRD',
            descricao: ev.tipo,
            auto_generated: true,
            fator_utilizacao: ev.fatorUtilizacao
          }));

        state.eventosSimulados.push(...mapped);

        // Expande o horizonte automaticamente se a janela de recálculo ultrapassar o horizonte atual
        const [by, bm] = mesDe(state.dados.mes_base).split('-').map(Number);
        const [wy, wm] = String(windowEnd).slice(0, 7).split('-').map(Number);
        const monthsNeeded = Math.max(1, (wy - by) * 12 + (wm - bm));
        if (monthsNeeded > state.horizonte) {
          state.horizonte = monthsNeeded;
          document.querySelector('#sim-horizonte').value = String(state.horizonte);
          populateEditMonthSelect();
        }

        recalculateAndRender();
        showBanner(
          `${mapped.length} MPP(s) automática(s) aplicada(s) ao cenário (${mode === 'replace' ? 'substituindo oficiais na janela' : 'mantendo existentes'}). Clique em "Salvar Cenário" para guardar.`,
          false
        );
      },
      onSaveScenariosBatch: async ({ baseName, windowStart, windowEnd, tipos, mode, events }) => {
        const grouped = new Map();
        for (const ev of events) {
          if (!grouped.has(ev.plantId)) grouped.set(ev.plantId, []);
          grouped.get(ev.plantId).push(ev);
        }
        const [by, bm] = mesDe(state.dados.mes_base).split('-').map(Number);
        const [wy, wm] = String(windowEnd).slice(0, 7).split('-').map(Number);
        const horizonteMeses = Math.max(state.horizonte || 24, (wy - by) * 12 + (wm - bm));
        let savedCount = 0;

        for (const [plantId, plantEvents] of grouped.entries()) {
          const usinaMeta = (state.dados.usinas || []).find((u) => Number(u.plantId) === Number(plantId));
          const codCeg = usinaMeta?.cod_ceg || plantEvents[0]?.codCeg || null;
          const plantName = usinaMeta?.usina || plantEvents[0]?.plantName || `UHE ${plantId}`;
          const idRef = Number(usinaMeta?.id_referencia) || 0.95;
          const ugNumbers = [...new Set(plantEvents.map((e) => Number(e.numeroUg)).filter((n) => Number.isFinite(n)))];
          const mppExclusoes = mode === 'replace' && codCeg
            ? [{ cod_ceg: codCeg, ugs: ugNumbers, tipos, inicio: windowStart, fim: windowEnd }]
            : [];
          const scenarioName = grouped.size > 1 ? `${baseName} — ${plantName}`.slice(0, 100) : baseName.slice(0, 100);
          const payload = {
            nome: scenarioName,
            descricao: `Recálculo automático MPP (${tipos.join(', ')}) de ${fmtDia(windowStart)} a ${fmtDia(windowEnd)} · Modo: ${mode === 'replace' ? 'Substituir' : 'Manter'}`,
            plantId: Number(plantId),
            cod_ceg: codCeg,
            mes_base: state.dados.mes_base,
            horizonte_meses: horizonteMeses,
            id_referencia: idRef,
            config: {
              cod_ceg: codCeg,
              idRefPct: Number((idRef * 100).toFixed(3)),
              incluirPlano: true,
              aplicarExpurgos: state.aplicarExpurgos,
              edicoesManuais: {},
              mppExclusoes
            },
            eventos: plantEvents
              .filter((ev) => ev.numeroUg != null)
              .map((ev) => ({
                ug: String(ev.numeroUg),
                ugs: [Number(ev.numeroUg)],
                inicio: ev.start,
                termino: ev.end,
                retorno_diario: false,
                horas_brutas: ev.horasBrutas,
                expurgada: false,
                expurgo_horas: 0,
                destino_expurgo: 'HRD',
                campo_impacto: 'HDP',
                tipo: 'HDP',
                tipo_id: ev.typeId || null,
                tipo_codigo: ev.tipo,
                estagio: 'Auto (MPP)',
                classificacao: 'GUM',
                descricao: ev.tipo
              }))
          };
          await sendJson('/api/fid-simulator/scenarios', 'POST', payload);
          savedCount += 1;
        }
        await refreshScenarioCount();
        return { savedCount };
      }
    });
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });

  document.querySelector('#btn-open-event').addEventListener('click', () => openEventModal(null));
  document.querySelector('#btn-open-bulk-events').addEventListener('click', openBulkEventsModal);
  document.querySelector('#btn-panel-bulk-events').addEventListener('click', openBulkEventsModal);

  document.querySelector('#bulk-usina').addEventListener('change', (e) => {
    loadBulkPlant(e.target.value);
  });
  document.querySelector('#bulk-tipo-filtro').addEventListener('change', (e) => {
    bulkState.tipoFiltro = e.target.value;
    setBulkFeedback('');
    renderBulkPlantMeta(bulkState.ceg);
    renderBulkTable();
  });
  document.querySelector('#btn-bulk-add-row').addEventListener('click', () => {
    if (!bulkState.ceg) return;
    const rows = getBulkRows(bulkState.ceg);
    if (rows.length === 1 && rows[0]._isDefaultPlaceholder) {
      rows[0]._isDefaultPlaceholder = false;
    }
    const visible = getVisibleBulkRows(bulkState.ceg);
    const last = visible[visible.length - 1] || rows[rows.length - 1];
    rows.push(createDefaultBulkRow(
      bulkState.ceg,
      last ? { ...last, tipo_codigo: bulkState.tipoFiltro || last.tipo_codigo || '', descricao: '' } : null
    ));
    bulkState.touchedCegs.add(bulkState.ceg);
    setBulkFeedback('');
    renderBulkTable();
  });
  document.querySelector('#btn-bulk-import-plan').addEventListener('click', importPlanIntoBulk);
  document.querySelector('#btn-bulk-export-excel').addEventListener('click', () => void exportBulkExcel());
  document.querySelector('#btn-bulk-import-excel').addEventListener('click', () => {
    const fileInput = document.querySelector('#bulk-excel-file');
    fileInput.value = '';
    fileInput.click();
  });
  document.querySelector('#bulk-excel-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) void importBulkExcel(file);
  });
  document.querySelector('#btn-bulk-toggle-paste').addEventListener('click', () => {
    const box = document.querySelector('#bulk-paste-box');
    box.hidden = !box.hidden;
    if (!box.hidden) document.querySelector('#bulk-paste-input').focus();
  });
  document.querySelector('#btn-bulk-close-paste').addEventListener('click', () => {
    document.querySelector('#bulk-paste-box').hidden = true;
  });
  document.querySelector('#btn-bulk-parse-paste').addEventListener('click', () => {
    const raw = document.querySelector('#bulk-paste-input').value;
    if (!raw.trim()) {
      setBulkFeedback('Cole ao menos uma linha antes de importar.', 'error');
      return;
    }
    const { imported, errors } = parsePastedBulkRows(raw, bulkState.ceg);
    if (imported.length) {
      const rows = getBulkRows(bulkState.ceg);
      if (rows.length === 1 && rows[0]._isDefaultPlaceholder) rows.length = 0;
      rows.push(...imported);
      bulkState.touchedCegs.add(bulkState.ceg);
      renderBulkTable();
      document.querySelector('#bulk-paste-input').value = '';
      if (!errors.length) document.querySelector('#bulk-paste-box').hidden = true;
    }
    if (errors.length) {
      setBulkFeedback(
        `${imported.length} linha(s) importada(s). Avisos: ${errors.slice(0, 3).join(' ')}${errors.length > 3 ? ` (+${errors.length - 3})` : ''}`,
        'error'
      );
    } else {
      setBulkFeedback(`${imported.length} linha(s) importada(s) com sucesso.`, 'success');
    }
  });
  document.querySelector('#btn-bulk-clear').addEventListener('click', () => {
    if (!bulkState.ceg) return;
    bulkState.draftsByCeg.set(bulkState.ceg, []);
    bulkState.touchedCegs.add(bulkState.ceg);
    setBulkFeedback('');
    renderBulkTable();
  });
  document.querySelector('#btn-bulk-apply').addEventListener('click', () => applyBulkEvents({ openSaveAfter: false }));
  document.querySelector('#btn-bulk-apply-save').addEventListener('click', () => applyBulkEvents({ openSaveAfter: true }));

  ['#ev-inicio', '#ev-fim', '#ev-campo', '#ev-classificacao', '#ev-horas-brutas', '#ev-expurgo', '#ev-retorno'].forEach((sel) => {
    document.querySelector(sel).addEventListener('input', updateEventPreview);
    document.querySelector(sel).addEventListener('change', updateEventPreview);
  });

  document.querySelector('#form-sim-event').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const ev = readEventForm();
      ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
      if (state.editingEventUid) {
        state.eventosSimulados = state.eventosSimulados.map((item) => (item._uid === state.editingEventUid ? ev : item));
      } else {
        state.eventosSimulados.push(ev);
      }
      state.editingEventUid = null;
      document.querySelector('#modal-sim-event').close();
      recalculateAndRender();
    } catch (err) {
      document.querySelector('#ev-preview').textContent = err.message;
    }
  });

  document.querySelector('#btn-open-scenarios').addEventListener('click', () => void openScenariosModal());

  document.querySelector('#btn-open-save').addEventListener('click', () => {
    document.querySelector('#sc-nome').value = state.cenarioAtivo?.nome || '';
    document.querySelector('#sc-descricao').value = state.cenarioAtivo?.descricao || '';
    document.querySelector('#sc-save-feedback').textContent = '';
    document.querySelector('#modal-save-scenario').showModal();
  });

  document.querySelector('#form-save-scenario').addEventListener('submit', async (e) => {
    e.preventDefault();
    const feedback = document.querySelector('#sc-save-feedback');
    feedback.className = 'sim-feedback';
    feedback.textContent = 'Salvando cenário...';
    const usina = getSelectedUsina();
    const payload = {
      nome: document.querySelector('#sc-nome').value.trim(),
      descricao: document.querySelector('#sc-descricao').value.trim(),
      plantId: usina?.plantId || null,
      cod_ceg: state.ceg,
      mes_base: state.dados.mes_base,
      horizonte_meses: state.horizonte,
      id_referencia: Number(state.idRefPct) / 100,
      config: {
        cod_ceg: state.ceg,
        idRefPct: state.idRefPct,
        incluirPlano: state.incluirPlano,
        aplicarExpurgos: state.aplicarExpurgos,
        edicoesManuais: state.edicoesManuais,
        mppExclusoes: (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg)
      },
      eventos: state.eventosSimulados
        .filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg)
        .map((ev) => {
          const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
          return {
            ug: ev.ug,
            ugs: ev.ug === 'ALL' ? ['ALL'] : [Number(ev.ug)],
            inicio: ev.data_inicio,
            termino: ev.data_fim,
            retorno_diario: Boolean(ev.retorno_diario),
            horas_brutas: preview.horas_brutas,
            expurgada: Boolean(ev.expurgada || preview.expurgo_horas > 0),
            expurgo_horas: preview.expurgo_horas,
            destino_expurgo: ev.destino_expurgo || 'HRD',
            campo_impacto: ev.campo_impacto,
            tipo: ev.campo_impacto,
            tipo_codigo: ev.tipo_codigo || ev.campo_impacto,
            estagio: ev.auto_generated ? 'Auto (MPP)' : 'Planejado',
            classificacao: ev.classificacao,
            descricao: ev.descricao
          };
        })
    };
    try {
      const isUpdate = Boolean(state.cenarioAtivo?.id);
      const res = await sendJson(
        isUpdate ? `/api/fid-simulator/scenarios/${state.cenarioAtivo.id}` : '/api/fid-simulator/scenarios',
        isUpdate ? 'PUT' : 'POST',
        payload
      );
      state.cenarioAtivo = { ...payload, id: res.item.id };
      setActiveScenarioSubtitle(payload.nome);
      feedback.className = 'sim-feedback is-success';
      feedback.textContent = 'Cenário salvo com sucesso.';
      void refreshScenarioCount();
      setTimeout(() => document.querySelector('#modal-save-scenario').close(), 600);
    } catch (err) {
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = err.message;
    }
  });

  document.querySelector('#btn-open-commit').addEventListener('click', openCommitModal);

  document.querySelector('#form-commit-planning').addEventListener('submit', async (e) => {
    e.preventDefault();
    const feedback = document.querySelector('#commit-feedback');
    const typeId = Number(document.querySelector('#commit-type-id').value);
    const tiposByCode = new Map((state.dados?.tipos_manutencao || []).map((t) => [String(t.code || '').trim().toUpperCase(), Number(t.id)]));
    const ugs = getSelectedUgs();
    const events = state.eventosSimulados.filter((ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && ev.ug !== 'ALL');
    const selected = [...document.querySelectorAll('#commit-events-body input[type="checkbox"]:checked')]
      .map((chk) => events[Number(chk.dataset.eventIndex)])
      .filter(Boolean)
      .map((ev) => {
        const matchedUg = ugs.find((g) => String(g.ug) === String(ev.ug));
        const preview = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
        const resolvedTypeId = tiposByCode.get(String(ev.tipo_codigo || '').trim().toUpperCase()) || typeId;
        return {
          unitId: matchedUg.unitId,
          typeId: resolvedTypeId,
          start: ev.data_inicio,
          end: ev.data_fim,
          classification: ev.classificacao || 'GUM',
          expurgoHoras: preview.expurgo_horas,
          retornoDiario: Boolean(ev.retorno_diario),
          description: ev.descricao || 'Manutenção simulada (FID)',
          legend: ev.tipo_codigo || 'SIM-FID',
          autoGenerated: Boolean(ev.auto_generated),
          fatorUtilizacao: ev.fator_utilizacao ?? null
        };
      });
    if (!selected.length) {
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = 'Marque ao menos um evento válido com UG mapeada no SQL Server.';
      return;
    }
    feedback.className = 'sim-feedback';
    feedback.textContent = 'Gravando eventos em PLAN_MANUTENCAO...';
    try {
      const res = await sendJson('/api/fid-simulator/commit-planning', 'POST', { events: selected });
      feedback.className = 'sim-feedback is-success';
      feedback.textContent = `${res.total} evento(s) gravado(s) no planejamento oficial (IDs: ${res.createdIds.join(', ')}).`;
      await loadData();
    } catch (err) {
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = err.message;
    }
  });

  window.addEventListener('themechange', renderCharts);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => state.chartFid?.resize(), 120);
  });
}

async function init() {
  replaceLocalIcons();
  state.chartFid = initEnhancedChart('#sim-chart-fid');
  bindEvents();
  try {
    const dataPrefetch = getJson('/api/fid-simulator/data').catch(() => null);
    await initializeAuthenticatedPage();
    state.canSaveScenario = canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', null, 'SIMULADOR_FID');
    state.canCommitProduction = canAccess('PLANEJAMENTO', 'GRAVAR_PRODUCAO', null, 'SIMULADOR_FID');
    const prefetched = await dataPrefetch;
    if (prefetched) {
      state.dados = prefetched;
      await loadData(prefetched);
    } else {
      await loadData();
    }
  } catch (error) {
    showBanner(error.message || 'Não foi possível carregar o Simulador FID.', true);
  }
}

init();
