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
        <button type="submit" value="cancel">Cancelar</button>
        <button type="submit" value="confirm" autofocus></button>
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

const boundModalConfirmDocs = new WeakSet();
const FOOTER_SELECTOR = 'footer, .dialog-actions, .sim-dialog-footer, .mpp-dialog-footer, .ctg-confirm-actions';
const PRIMARY_BUTTON_SELECTOR = 'button.primary-action, button.primary-button, button.sim-btn-primary, button.mpp-btn-primary, button.sim-btn-accent';

function isNodeVisible(el) {
  if (!el || el.hidden) return false;
  return !el.closest?.('[hidden]');
}

function isInsideRoot(root, node) {
  if (!root || !node) return false;
  if (root === node) return true;
  if (typeof root.contains === 'function') return root.contains(node);
  let cur = node;
  while (cur) {
    if (cur === root) return true;
    cur = cur.parentNode;
  }
  return false;
}

function firstVisible(elements) {
  for (const el of elements || []) {
    if (isNodeVisible(el)) return el;
  }
  return null;
}

function findSubmitInRoot(root) {
  if (!root?.querySelectorAll) return null;
  return (
    firstVisible(root.querySelectorAll('button[type="submit"][value="confirm"]'))
    || firstVisible(root.querySelectorAll('button[type="submit"]:not([value="cancel"])'))
    || firstVisible(root.querySelectorAll('input[type="submit"]'))
  );
}

/** Localiza a ação principal de confirmação (ou fechamento, em modais de consulta) de um `<dialog>` aberto. */
export function findModalConfirmAction(dialog, targetEl = null) {
  if (!dialog) return null;

  const targetForm = targetEl?.closest?.('form');
  if (targetForm && isInsideRoot(dialog, targetForm)) {
    const submitBtn = findSubmitInRoot(targetForm);
    if (submitBtn) {
      return { type: 'submit', form: targetForm, button: submitBtn, disabled: Boolean(submitBtn.disabled) };
    }
  }

  const footers = [...(dialog.querySelectorAll?.(FOOTER_SELECTOR) || [])].filter(isNodeVisible);
  const scopes = [...footers, dialog];

  for (const scope of scopes) {
    const submitBtn = findSubmitInRoot(scope);
    if (submitBtn) {
      const form = submitBtn.form || submitBtn.closest?.('form');
      if (form && isInsideRoot(dialog, form)) {
        return { type: 'submit', form, button: submitBtn, disabled: Boolean(submitBtn.disabled) };
      }
      return { type: 'click', button: submitBtn, disabled: Boolean(submitBtn.disabled) };
    }

    const primaryBtn = firstVisible(scope.querySelectorAll?.(PRIMARY_BUTTON_SELECTOR));
    if (primaryBtn) {
      return { type: 'click', button: primaryBtn, disabled: Boolean(primaryBtn.disabled) };
    }
  }

  const closeBtn = [...(dialog.querySelectorAll?.('[data-close-dialog], .table-modal-close') || [])]
    .find((btn) => isNodeVisible(btn) && !btn.disabled);
  if (closeBtn) {
    return { type: 'click', button: closeBtn, isCloseOnly: true, disabled: false };
  }

  return null;
}

/** Confirma e executa a ação principal de um `<dialog>` aberto. */
export function confirmOpenModal(dialog, targetEl = null) {
  const action = findModalConfirmAction(dialog, targetEl);
  if (!action || action.disabled) return false;
  if (action.type === 'submit') {
    if (typeof action.form?.requestSubmit === 'function') {
      action.form.requestSubmit(action.button);
    } else {
      action.button?.click?.();
    }
    return true;
  }
  if (action.type === 'click') {
    action.button?.click?.();
    return true;
  }
  return false;
}

/**
 * Registra atalho global para confirmar e fechar o `<dialog open>` mais ao topo ao pressionar Enter
 * (ou Ctrl+S), preservando botões focados, campos de busca, Shift+Enter em textareas e handlers que já chamaram preventDefault().
 */
export function bindGlobalModalEnterConfirm(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.addEventListener !== 'function' || boundModalConfirmDocs.has(doc)) return;
  boundModalConfirmDocs.add(doc);

  doc.addEventListener('keydown', (event) => {
    if (!event || event.defaultPrevented || event.isComposing) return;
    const openDialogs = [...(doc.querySelectorAll?.('dialog[open]') || [])];
    const dialog = openDialogs.filter((item) => !item.matches?.('[data-modal-confirm="off"]')).at(-1);
    if (!dialog) return;

    const keyLower = String(event.key || '').toLowerCase();
    const isSaveShortcut = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && keyLower === 's';
    if (isSaveShortcut) {
      event.preventDefault();
      confirmOpenModal(dialog, event.target);
      return;
    }

    const isPlainEnter = event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (!isPlainEnter) return;

    const target = event.target || doc.activeElement;
    if (target?.closest?.('button, a[href], summary, [role="button"]')) return;

    const tag = String(target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' && String(target?.type || '').toLowerCase() === 'search') return;

    const action = findModalConfirmAction(dialog, target);
    if (!action) return;

    event.preventDefault();
    if (!action.disabled) {
      confirmOpenModal(dialog, target);
    }
  });
}
