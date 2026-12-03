const assert = require('node:assert/strict');
const { test } = require('node:test');

test('atualização periódica pausa em aba oculta, evita concorrência e limpa listeners', async () => {
  const { startAutoRefresh } = await import('../public/js/auto-refresh.mjs');
  const listeners = new Map();
  let tick;
  let cleared = false;
  const doc = {
    hidden: false,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name)
  };
  const win = {
    setInterval(fn, ms) { tick = fn; assert.equal(ms, 60000); return 1; },
    clearInterval() { cleared = true; },
    addEventListener: doc.addEventListener,
    removeEventListener: doc.removeEventListener
  };
  let count = 0;
  let resolve;
  const stop = startAutoRefresh(() => { count++; return new Promise(r => { resolve = r; }); }, { doc, win });
  const first = tick();
  await tick();
  assert.equal(count, 1);
  resolve();
  await first;
  doc.hidden = true;
  await tick();
  assert.equal(count, 1);
  doc.hidden = false;
  const visible = listeners.get('visibilitychange')();
  assert.equal(count, 2);
  resolve();
  await visible;
  stop();
  await tick();
  assert.equal(count, 2);
  assert.equal(cleared, true);
  assert.equal(listeners.size, 0);
});
