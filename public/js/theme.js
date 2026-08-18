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
})();
