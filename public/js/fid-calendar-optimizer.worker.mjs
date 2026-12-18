import { inspectCalendar, optimizeCalendar } from './fid-calendar-optimizer-model.mjs?v=20261217-aji';

let solver;
self.addEventListener('message', async ({ data }) => {
  try {
    if (data.action === 'inspect') {
      self.postMessage({ result: inspectCalendar(data.payload) });
      return;
    }
    solver ??= import('/vendor/highs/highs.mjs').then(({ default: loadHighs }) => loadHighs());
    self.postMessage({ result: optimizeCalendar(await solver, data.payload, data.options) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
