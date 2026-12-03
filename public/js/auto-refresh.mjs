/** Atualiza dados de páginas abertas, pausando enquanto a aba está oculta. */
export function startAutoRefresh(refresh, { intervalMs = 60000, doc = document, win = window } = {}) {
  let pending = false;
  let stopped = false;
  const run = async () => {
    if (stopped || doc.hidden || pending) return;
    pending = true;
    try { await refresh(); }
    catch (error) { console.error('Falha na atualização automática:', error.message); }
    finally { pending = false; }
  };
  const timer = win.setInterval(run, intervalMs);
  doc.addEventListener('visibilitychange', run);
  const stop = () => {
    stopped = true;
    win.clearInterval(timer);
    doc.removeEventListener('visibilitychange', run);
    win.removeEventListener('pagehide', onPageHide);
  };
  const onPageHide = (event) => { if (!event.persisted) stop(); };
  win.addEventListener('pagehide', onPageHide);
  return stop;
}
