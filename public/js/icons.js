/**
 * Substitui marcadores de ícone por elementos que usam os SVGs locais como máscara.
 * A máscara preserva `currentColor`, permitindo as cores definidas no CSS.
 */
export function replaceLocalIcons(root = document) {
  root.querySelectorAll('[data-local-icon]').forEach((placeholder) => {
    const iconName = String(placeholder.dataset.localIcon || '').trim();
    if (!/^[a-z0-9-]+$/i.test(iconName)) return;
    const icon = document.createElement('span');

    icon.className = `${placeholder.className || ''} local-icon`.trim();
    const iconPath = `/assets/icons/${iconName}.svg`;
    icon.style.setProperty('--icon', `url('${iconPath}')`);
    icon.setAttribute('aria-hidden', 'true');
    placeholder.replaceWith(icon);
  });
}
