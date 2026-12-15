import { mesDe } from './fid-engine.mjs?v=20261215-1';

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);

const NUM_FMT_CACHE = new Map();
function getNumFmt(minD, maxD) {
  const key = `${minD}|${maxD}`;
  let fmt = NUM_FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: minD, maximumFractionDigits: maxD });
    NUM_FMT_CACHE.set(key, fmt);
  }
  return fmt;
}
const FMT_HOURS_6 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 });
export const FMT_SHORT_DT = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

export const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? getNumFmt(d, d).format(Number(v))
  : '—');
export const fmtHours = (v) => (Number.isFinite(Number(v))
  ? FMT_HOURS_6.format(Number(v))
  : '—');
export const fmtHoursMin = (v, minDecimals = 2) => (Number.isFinite(Number(v))
  ? getNumFmt(minDecimals, 6).format(Number(v))
  : '—');
export const fmtTooltipNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
  ? FMT_HOURS_6.format(Number(v))
  : '—');
export const optionalHours = (value) => (value === '' || value == null ? undefined : Number(value));
export const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');
export const fmtMes = (ym) => {
  if (!ym) return '—';
  const s = mesDe(ym);
  return `${s.slice(5, 7)}/${s.slice(0, 4)}`;
};
export const fmtDia = (iso) => {
  if (!iso) return '—';
  const s = String(iso);
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
};

const RESET_Y_ICON_PATH = 'path://M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

let paletteCache = { dark: null, value: null };
export function palette() {
  const dark = isDarkTheme();
  if (paletteCache.dark === dark && paletteCache.value) return paletteCache.value;
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  const value = {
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
  paletteCache = { dark, value };
  return value;
}

function arredondarEscalaY(valor, span) {
  if (!Number.isFinite(valor)) return valor;
  const mag = Math.abs(span || 1);
  const casas = mag >= 100 ? 0 : mag >= 10 ? 1 : mag >= 1 ? 2 : mag >= 0.1 ? 3 : 4;
  return Number(valor.toFixed(casas));
}

export function limitesEixoYComRef(refVal, margem, casas = 2, teto = null) {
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

  let cachedCanvasBox = null;
  let cachedGeo = null;
  let isHoveringY = false;
  let dragRaf = 0;
  let pendingDragRange = null;
  const invalidateYCache = () => {
    cachedCanvasBox = null;
    cachedGeo = null;
  };
  dom.addEventListener('pointerenter', invalidateYCache, { passive: true });
  window.addEventListener('resize', invalidateYCache, { passive: true });
  window.addEventListener('scroll', invalidateYCache, { passive: true, capture: true });

  function estaNaFaixaY(ev, { fresh = false } = {}) {
    if (!estado.habilitado) return null;
    const geo = (!fresh && cachedGeo) ? cachedGeo : obterGeometriaY();
    if (!geo) return null;
    cachedGeo = geo;
    if (fresh || !cachedCanvasBox) {
      const alvoBox = dom.querySelector('canvas') || dom;
      cachedCanvasBox = alvoBox.getBoundingClientRect();
    }
    const box = cachedCanvasBox;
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
      pendingDragRange = [novoMin, novoMax];
      if (!dragRaf) {
        dragRaf = window.requestAnimationFrame(() => {
          dragRaf = 0;
          if (!pendingDragRange) return;
          const [mn, mx] = pendingDragRange;
          pendingDragRange = null;
          aplicarEscalaY(mn, mx, true);
          cachedGeo = null;
        });
      }
      return;
    }
    const nextHover = Boolean(estaNaFaixaY(ev));
    if (nextHover !== isHoveringY) {
      isHoveringY = nextHover;
      dom.classList.toggle('chart-yscale-hover', nextHover);
    }
  });

  dom.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const hit = estaNaFaixaY(ev, { fresh: true });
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

export function initEnhancedChart(selector) {
  const dom = document.querySelector(selector);
  const instance = window.echarts.init(dom, null, { renderer: 'canvas' });
  const origSetOption = instance.setOption.bind(instance);
  anexarAjusteEixoY(instance, dom, origSetOption);
  instance.setOption = (option, ...rest) => {
    if (option && typeof option === 'object') {
      const yCfg = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
      const temEixoYNumerico = Boolean(yCfg && (!yCfg.type || yCfg.type === 'value'));
      if (instance.__yScale && yCfg) {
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

export function resetChartPalette() {
  paletteCache = { dark: null, value: null };
}
