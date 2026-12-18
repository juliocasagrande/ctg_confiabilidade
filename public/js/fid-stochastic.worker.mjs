import { runStochasticSuite } from './fid-stochastic-engine.mjs?v=20261217-aji';

self.addEventListener('message', ({ data }) => {
  try {
    const result = runStochasticSuite(data.input, data.config, data.strategy);
    if (data.originalInput) {
      const original = runStochasticSuite(data.originalInput, data.config, data.strategy, { seed: result.seed });
      result.calendarOriginal = original.analyses[original.activeIndex];
    }
    self.postMessage({ id: data.id, result });
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message });
  }
});
