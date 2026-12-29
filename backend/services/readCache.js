'use strict';
const { recordCache } = require('./performanceMetrics');
/** Cache limitado de leituras compartilhadas; sessões e permissões ficam fora dele. */
function createReadCache({ ttlMs = 15000, maxEntries = 32, now = Date.now, name = null } = {}) {
  const entries = new Map();
  return {
    get(key, load) {
      if (ttlMs <= 0) return Promise.resolve().then(load);
      const cached = entries.get(key);
      if (cached && (cached.pending || cached.expiresAt > now())) {
        recordCache(name, cached.pending ? 'shared' : 'hit');
        entries.delete(key); entries.set(key, cached);
        return cached.promise;
      }
      recordCache(name, 'miss');
      entries.delete(key);
      for (const [entryKey, value] of entries) if (!value.pending && value.expiresAt <= now()) entries.delete(entryKey);
      if (entries.size >= maxEntries) {
        const old = [...entries].find(([, value]) => !value.pending);
        if (old) {
          entries.delete(old[0]);
          recordCache(name, 'evicted');
        } else return Promise.reject(Object.assign(new Error('Muitas consultas em andamento. Tente novamente.'), { statusCode: 503 }));
      }
      const entry = { pending: true, expiresAt: 0, promise: null };
      entry.promise = Promise.resolve().then(load).then(value => {
        entry.pending = false; entry.expiresAt = now() + ttlMs; return value;
      }, error => { if (entries.get(key) === entry) entries.delete(key); throw error; });
      entries.set(key, entry);
      return entry.promise;
    },
    delete(key) { entries.delete(key); },
    clear() {
      if (entries.size) recordCache(name, 'invalidated');
      entries.clear();
    }
  };
}
const configuredTtl = Number(process.env.ENG_READ_CACHE_TTL_MS ?? 15000);
const safeTtl = Number.isFinite(configuredTtl) ? Math.min(60000, Math.max(0, configuredTtl)) : 15000;
const executiveCache = createReadCache({ name: 'executiveCache', ttlMs: safeTtl, maxEntries: 32 });
const forecastCache = createReadCache({ name: 'forecastCache', ttlMs: safeTtl, maxEntries: 32 });
const catalogCache = createReadCache({ name: 'catalogCache', ttlMs: safeTtl > 0 ? Math.max(safeTtl, 30000) : 0, maxEntries: 32 });
const sagerFranchiseCache = createReadCache({ name: 'sagerFranchiseCache', ttlMs: safeTtl > 0 ? Math.max(safeTtl, 60000) : 0, maxEntries: 8 });
const fidDataCache = createReadCache({ name: 'fidDataCache', ttlMs: safeTtl > 0 ? Math.max(safeTtl, 120000) : 0, maxEntries: 16 });
const sagerEventsCache = createReadCache({ name: 'sagerEventsCache', ttlMs: safeTtl > 0 ? Math.max(safeTtl, 300000) : 0, maxEntries: 16 });
function clearFidCaches() {
  forecastCache.clear();
  fidDataCache.clear();
  sagerEventsCache.clear();
}
function clearAllCaches() {
  executiveCache.clear();
  catalogCache.clear();
  sagerFranchiseCache.clear();
  clearFidCaches();
}
module.exports = {
  createReadCache,
  executiveCache,
  forecastCache,
  catalogCache,
  sagerFranchiseCache,
  fidDataCache,
  sagerEventsCache,
  clearFidCaches,
  clearAllCaches
};
