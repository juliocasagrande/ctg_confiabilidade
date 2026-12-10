/** Gerencia a preferência visual compartilhada pelas telas do dashboard. */
(function initializeThemeManager() {
  const STORAGE_KEY = 'ctg-dashboard-theme';
  const DARK_THEME_COLOR = '#06131f';
  const LIGHT_THEME_COLOR = '#f4f7fa';

  /** Retorna o tema salvo, usando dark como padrão para preservar a interface original. */
  function getSavedTheme() {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }

  /** Atualiza controles, textos auxiliares e a versão do logotipo. */
  function syncThemeElements(theme) {
    const isLight = theme === 'light';
    document.querySelectorAll('.theme-toggle').forEach((button) => {
      button.setAttribute('aria-pressed', String(isLight));
      button.setAttribute('aria-label', isLight ? 'Ativar tema escuro' : 'Ativar tema claro');
      button.title = isLight ? 'Ativar tema escuro' : 'Ativar tema claro';
    });
    document.querySelectorAll('[data-theme-label]').forEach((label) => {
      label.textContent = isLight ? 'Claro' : 'Escuro';
    });
    document.querySelectorAll('.logo').forEach((logo) => {
      logo.src = isLight ? '/assets/ctg-light.png' : '/assets/ctg-dark.png';
    });
  }

  /** Aplica o tema e notifica componentes que desenham cores via JavaScript. */
  function applyTheme(theme, persist = false) {
    const normalizedTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = normalizedTheme;
    document.documentElement.style.colorScheme = normalizedTheme;

    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.content = normalizedTheme === 'light' ? LIGHT_THEME_COLOR : DARK_THEME_COLOR;
    }

    if (persist) {
      try { window.localStorage.setItem(STORAGE_KEY, normalizedTheme); } catch { /* armazenamento pode estar indisponível */ }
    }

    syncThemeElements(normalizedTheme);
    window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: normalizedTheme } }));
  }

  /** Registra todos os botões de alternância presentes na página. */
  function bindThemeControls() {
    syncThemeElements(document.documentElement.dataset.theme);
    document.querySelectorAll('.theme-toggle').forEach((button) => {
      button.addEventListener('click', () => {
        const nextTheme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
        applyTheme(nextTheme, true);
      });
    });
  }

  applyTheme(getSavedTheme());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindThemeControls, { once: true });
  } else {
    bindThemeControls();
  }

  window.CTGTheme = { apply: applyTheme, current: () => document.documentElement.dataset.theme };

  /**
   * Corrige borramento de texto em gráficos e tooltips ECharts em telas Windows com escala fracionária (125%/150%):
   * - Garante superamostragem mínima 2x no canvas (`devicePixelRatio >= 2`).
   * - Converte `translate3d(x, y, 0)` + `will-change: transform` das tooltips HTML do ECharts em `left`/`top`
   *   inteiros com `transform: none`, evitando rasterização borrada em camada GPU.
   */
  (function installCrispEchartsSupport() {
    const TRANSLATE3D_RE = /^translate3d\(\s*(-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px,\s*0(?:px)?\s*\)$/i;
    const observedContainers = new WeakSet();
    const observedTooltips = new WeakSet();
    let bodyObserved = false;

    function flattenTooltipTransform(el) {
      if (!el || el.nodeType !== 1 || !el.style) return;
      const transform = el.style.transform;
      if (!transform || transform === 'none') return;
      const match = TRANSLATE3D_RE.exec(transform.trim());
      if (!match) return;
      el.style.left = `${Math.round(Number(match[1]))}px`;
      el.style.top = `${Math.round(Number(match[2]))}px`;
      el.style.transform = 'none';
      if (el.style.willChange && el.style.willChange !== 'auto') {
        el.style.willChange = 'auto';
      }
      if (el.style.transition && el.style.transition.includes('transform')) {
        el.style.transition = 'opacity 0.12s ease, visibility 0.12s ease';
      }
    }

    function watchTooltipElement(el) {
      if (!el || el.nodeType !== 1 || observedTooltips.has(el)) return;
      observedTooltips.add(el);
      flattenTooltipTransform(el);
      const attrObserver = new MutationObserver(() => flattenTooltipTransform(el));
      attrObserver.observe(el, { attributes: true, attributeFilter: ['style'] });
    }

    function isEchartsTooltipNode(node) {
      if (!node || node.nodeType !== 1 || node.tagName !== 'DIV') return false;
      const style = node.style;
      if (!style) return false;
      return style.position === 'absolute' && (
        style.zIndex === '9999999'
        || style.willChange === 'transform'
        || TRANSLATE3D_RE.test((style.transform || '').trim())
      );
    }

    function observeChartContainer(container) {
      if (!container || observedContainers.has(container) || typeof MutationObserver === 'undefined') return;
      observedContainers.add(container);
      Array.from(container.children).forEach((child) => {
        if (isEchartsTooltipNode(child)) watchTooltipElement(child);
      });
      const childObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (isEchartsTooltipNode(node)) watchTooltipElement(node);
          }
        }
      });
      childObserver.observe(container, { childList: true });

      if (!bodyObserved && document.body) {
        bodyObserved = true;
        const bodyObserver = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (isEchartsTooltipNode(node)) watchTooltipElement(node);
            }
          }
        });
        bodyObserver.observe(document.body, { childList: true });
      }
    }

    function wrapInit(rawInit) {
      if (typeof rawInit !== 'function' || rawInit.__ctgCrispWrapped) return rawInit;
      const wrapped = function ctgCrispEchartsInit(dom, theme, opts) {
        const nativeDpr = Number(window.devicePixelRatio) || 1;
        const requestedDpr = opts && typeof opts === 'object' ? Number(opts.devicePixelRatio) : NaN;
        const crispDpr = Math.max(Number.isFinite(requestedDpr) ? requestedDpr : nativeDpr, 2);
        const nextOpts = opts && typeof opts === 'object'
          ? { ...opts, devicePixelRatio: crispDpr }
          : { devicePixelRatio: crispDpr };
        const instance = rawInit.call(this, dom, theme, nextOpts);
        observeChartContainer(dom);
        return instance;
      };
      wrapped.__ctgCrispWrapped = true;
      return wrapped;
    }

    function patchEchartsNamespace(ns) {
      if (!ns || typeof ns !== 'object' || ns.__ctgCrispPatched) return ns;
      ns.__ctgCrispPatched = true;
      if (typeof ns.init === 'function') {
        ns.init = wrapInit(ns.init);
        return ns;
      }
      let currentInit;
      try {
        Object.defineProperty(ns, 'init', {
          configurable: true,
          enumerable: true,
          get() { return currentInit; },
          set(fn) { currentInit = wrapInit(fn); }
        });
      } catch {
        // fallback silencioso se o objeto não for configurável
      }
      return ns;
    }

    if (window.echarts) {
      patchEchartsNamespace(window.echarts);
      return;
    }

    let currentEcharts;
    try {
      Object.defineProperty(window, 'echarts', {
        configurable: true,
        enumerable: true,
        get() { return currentEcharts; },
        set(val) { currentEcharts = patchEchartsNamespace(val); }
      });
    } catch {
      // fallback silencioso
    }
  })();
})();
