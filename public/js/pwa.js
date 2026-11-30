/** Gerencia registro do Service Worker, instalação PWA, atualizações e status de rede. */
(function initializePwaManager() {
  const DISMISS_INSTALL_KEY = 'ctg-pwa-install-dismissed';
  const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

  let deferredPrompt = null;
  let registrationRef = null;
  let lastUpdateCheckAt = 0;
  let refreshing = false;

  let sidebarInstallButton = null;
  let floatingInstallBanner = null;
  let updateBanner = null;
  let networkBanner = null;
  let networkHideTimer = null;

  /** Indica se a aplicação já está sendo executada como PWA instalado. */
  function isStandalone() {
    return Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || window.navigator.standalone === true
    );
  }

  /** Cria o SVG do ícone de instalação sem depender do carregador externo de ícones. */
  function createInstallIconSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const paths = [
      ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
      ['polyline', { points: '7 10 12 15 17 10' }],
      ['line', { x1: '12', y1: '15', x2: '12', y2: '3' }]
    ];
    for (const [tag, attrs] of paths) {
      const node = document.createElementNS(svgNS, tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      svg.appendChild(node);
    }
    return svg;
  }

  /** Remove os controles visuais de instalação. */
  function hideInstallUi() {
    if (sidebarInstallButton) {
      sidebarInstallButton.remove();
      sidebarInstallButton = null;
    }
    if (floatingInstallBanner) {
      floatingInstallBanner.remove();
      floatingInstallBanner = null;
    }
  }

  /** Aciona o diálogo nativo de instalação do navegador. */
  async function promptInstall() {
    if (!deferredPrompt) return false;
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice && choice.outcome === 'accepted') {
        hideInstallUi();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /** Exibe o botão de instalação no rodapé da sidebar ou como banner discreto. */
  function showInstallUi() {
    if (!deferredPrompt || isStandalone()) return;

    const sidebarActions = document.querySelector('.sidebar-utility-actions');
    if (sidebarActions) {
      if (!sidebarInstallButton) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'pwa-install-button';
        button.className = 'sidebar-icon-btn pwa-install-sidebar-btn';
        button.title = 'Instalar aplicativo';
        button.setAttribute('aria-label', 'Instalar aplicativo');
        button.appendChild(createInstallIconSvg());
        button.addEventListener('click', () => { void promptInstall(); });
        sidebarActions.prepend(button);
        sidebarInstallButton = button;
      }
      return;
    }

    try {
      if (window.sessionStorage.getItem(DISMISS_INSTALL_KEY) === '1') return;
    } catch { /* sessionStorage opcional */ }

    if (floatingInstallBanner || !document.body) return;

    const banner = document.createElement('aside');
    banner.className = 'pwa-toast-banner pwa-install-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Instalar aplicativo');

    const copy = document.createElement('div');
    copy.className = 'pwa-toast-copy';
    const title = document.createElement('strong');
    title.textContent = 'Instalar aplicativo';
    const subtitle = document.createElement('span');
    subtitle.textContent = 'Acesse o painel CTG diretamente pela área de trabalho.';
    copy.append(title, subtitle);

    const actions = document.createElement('div');
    actions.className = 'pwa-toast-actions';

    const installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.className = 'pwa-btn pwa-btn-primary pwa-btn-sm';
    installBtn.textContent = 'Instalar';
    installBtn.addEventListener('click', () => { void promptInstall(); });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pwa-btn pwa-btn-ghost pwa-btn-sm';
    closeBtn.textContent = 'Agora não';
    closeBtn.addEventListener('click', () => {
      try { window.sessionStorage.setItem(DISMISS_INSTALL_KEY, '1'); } catch { /* noop */ }
      hideInstallUi();
    });

    actions.append(installBtn, closeBtn);
    banner.append(copy, actions);
    document.body.appendChild(banner);
    floatingInstallBanner = banner;
  }

  /** Exibe aviso discreto quando há uma nova versão pronta do Service Worker. */
  function showUpdateBanner(worker) {
    if (!worker || !document.body) return;
    if (updateBanner) updateBanner.remove();

    const banner = document.createElement('aside');
    banner.className = 'pwa-toast-banner pwa-update-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    const copy = document.createElement('div');
    copy.className = 'pwa-toast-copy';
    const title = document.createElement('strong');
    title.textContent = 'Nova versão disponível';
    const subtitle = document.createElement('span');
    subtitle.textContent = 'Atualize para carregar as melhorias mais recentes.';
    copy.append(title, subtitle);

    const actions = document.createElement('div');
    actions.className = 'pwa-toast-actions';

    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.className = 'pwa-btn pwa-btn-primary pwa-btn-sm';
    updateBtn.textContent = 'Atualizar';
    updateBtn.addEventListener('click', () => {
      updateBtn.disabled = true;
      updateBtn.textContent = 'Atualizando...';
      worker.postMessage({ type: 'SKIP_WAITING' });
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'pwa-btn pwa-btn-ghost pwa-btn-sm';
    dismissBtn.textContent = 'Depois';
    dismissBtn.addEventListener('click', () => {
      banner.remove();
      updateBanner = null;
    });

    actions.append(updateBtn, dismissBtn);
    banner.append(copy, actions);
    document.body.appendChild(banner);
    updateBanner = banner;
  }

  /** Exibe indicador visual quando o navegador perde ou recupera conexão. */
  function showNetworkStatus(isOnline) {
    if (!document.body) return;
    if (networkHideTimer) {
      window.clearTimeout(networkHideTimer);
      networkHideTimer = null;
    }

    if (isOnline && !networkBanner) return;

    if (!networkBanner) {
      networkBanner = document.createElement('div');
      networkBanner.className = 'pwa-network-banner';
      networkBanner.setAttribute('role', 'status');
      networkBanner.setAttribute('aria-live', 'polite');
      document.body.appendChild(networkBanner);
    }

    networkBanner.classList.toggle('is-online', isOnline);
    networkBanner.classList.toggle('is-offline', !isOnline);
    networkBanner.textContent = isOnline
      ? 'Conexão restabelecida.'
      : 'Sem conexão com a rede — aguardando restabelecimento.';

    if (isOnline) {
      networkHideTimer = window.setTimeout(() => {
        if (networkBanner) {
          networkBanner.remove();
          networkBanner = null;
        }
      }, 3000);
    }
  }

  /** Monitora atualizações de um Service Worker registrado. */
  function trackRegistrationUpdates(registration) {
    if (!registration) return;

    if (registration.waiting && navigator.serviceWorker.controller) {
      showUpdateBanner(registration.waiting);
    }

    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdateBanner(registration.waiting || installing);
        }
      });
    });
  }

  /** Solicita verificação de atualização do Service Worker com limitação de frequência. */
  async function checkForUpdate(force = false) {
    if (!registrationRef) return;
    const now = Date.now();
    if (!force && now - lastUpdateCheckAt < UPDATE_CHECK_INTERVAL_MS) return;
    lastUpdateCheckAt = now;
    try {
      await registrationRef.update();
    } catch {
      // Ignora falhas temporárias de rede durante a verificação em segundo plano.
    }
  }

  /** Registra o Service Worker no escopo raiz da aplicação. */
  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const isSecure = window.isSecureContext || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (!isSecure) return;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    try {
      registrationRef = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
        updateViaCache: 'none'
      });
      lastUpdateCheckAt = Date.now();
      trackRegistrationUpdates(registrationRef);
    } catch (error) {
      console.warn('Não foi possível registrar o Service Worker PWA:', error?.message || error);
    }
  }

  function bindLifecycleEvents() {
    if (isStandalone()) {
      document.documentElement.dataset.pwaDisplay = 'standalone';
    }

    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredPrompt = event;
      showInstallUi();
    });

    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      hideInstallUi();
      document.documentElement.dataset.pwaDisplay = 'standalone';
    });

    window.addEventListener('offline', () => showNetworkStatus(false));
    window.addEventListener('online', () => showNetworkStatus(true));
    if (navigator.onLine === false) {
      showNetworkStatus(false);
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate(false);
      }
    });

    if (deferredPrompt) {
      showInstallUi();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindLifecycleEvents, { once: true });
  } else {
    bindLifecycleEvents();
  }

  if (document.readyState === 'complete') {
    void registerServiceWorker();
  } else {
    window.addEventListener('load', () => { void registerServiceWorker(); }, { once: true });
  }

  window.CTGPwa = {
    canInstall: () => Boolean(deferredPrompt),
    promptInstall,
    isStandalone,
    checkForUpdate: () => checkForUpdate(true)
  };
})();
