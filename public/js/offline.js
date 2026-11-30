/** Gerencia a recuperação automática da página de contingência offline. */
(function initializeOfflinePage() {
  const retryButton = document.getElementById('offline-retry-btn');
  const statusEl = document.getElementById('offline-status');

  function attemptReconnect() {
    if (statusEl) statusEl.textContent = 'Verificando conexão...';
    window.location.reload();
  }

  if (retryButton) {
    retryButton.addEventListener('click', attemptReconnect);
  }

  window.addEventListener('online', () => {
    if (statusEl) statusEl.textContent = 'Conexão restabelecida. Recarregando...';
    window.setTimeout(() => window.location.reload(), 400);
  });
})();
