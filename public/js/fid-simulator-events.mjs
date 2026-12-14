export function closeAllHeaderMenus() {
  document.querySelectorAll('.sim-split-menu').forEach((wrap) => {
    const caret = wrap.querySelector('.sim-split-caret');
    const menu = wrap.querySelector('.sim-dropdown-menu');
    if (menu) menu.hidden = true;
    if (caret) caret.setAttribute('aria-expanded', 'false');
  });
}

function toggleHeaderMenu(menuId, caretId) {
  const menu = document.querySelector(menuId);
  const caret = document.querySelector(caretId);
  if (!menu || !caret) return;
  const willOpen = menu.hidden;
  closeAllHeaderMenus();
  menu.hidden = !willOpen;
  caret.setAttribute('aria-expanded', String(willOpen));
}

export function bindHeaderMenus() {
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.sim-split-menu')) closeAllHeaderMenus();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllHeaderMenus();
  });
  for (const [menu, button] of [
    ['#menu-simulate', '#btn-toggle-simulate-menu'],
    ['#menu-save', '#btn-toggle-save-menu']
  ]) {
    document.querySelector(button)?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleHeaderMenu(menu, button);
    });
  }
}

export function bindChartEvents({ onThemeChange, onResize }) {
  window.addEventListener('themechange', onThemeChange);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(onResize, 120);
  });
}
