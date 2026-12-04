export function createToast(selector, durationMs) {
  let timer;
  return (message, variant = 'info') => {
    const toast = document.querySelector(selector);
    if (!toast) return;
    toast.dataset.toastVariant = variant;
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(timer);
    timer = setTimeout(() => toast.classList.remove('visible'), durationMs);
  };
}

export function confirmAction({ title, message, confirmLabel = 'Confirmar', variant = 'primary' }) {
  if (document.querySelector('.ctg-confirm')) return Promise.resolve(false);

  const trigger = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'ctg-confirm';
  dialog.dataset.variant = variant;
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-labelledby', 'ctg-confirm-title');
  dialog.setAttribute('aria-describedby', 'ctg-confirm-description');
  dialog.innerHTML = `
    <form method="dialog">
      <div class="ctg-confirm-copy">
        <h2 id="ctg-confirm-title"></h2>
        <p id="ctg-confirm-description"></p>
      </div>
      <div class="ctg-confirm-actions">
        <button type="submit" value="cancel" autofocus>Cancelar</button>
        <button type="submit" value="confirm"></button>
      </div>
    </form>`;
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('p').textContent = message;
  dialog.querySelector('[value="confirm"]').textContent = confirmLabel;
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close('cancel');
  });
  document.body.append(dialog);

  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'confirm';
      dialog.remove();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      resolve(accepted);
    }, { once: true });
    dialog.showModal();
  });
}
