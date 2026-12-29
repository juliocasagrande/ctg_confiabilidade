/**
 * Cache local exclusivamente no navegador (IndexedDB com fallback em memória)
 * para o snapshot normalizado da prévia SAGER.
 *
 * Regras de segurança:
 * - Armazena apenas o snapshot normalizado autorizado (nunca XLSX bruto, comentários ou tokens).
 * - Segregado por scopeKey opaco do usuário + ambiente; TTL fixo de 24h sem renovação silenciosa.
 * - Valida schema, finitude, horas, escopo, TTL e compatibilidade da base oficial ao recuperar.
 * - Sincroniza remoção/atualização entre abas via BroadcastChannel sem trafegar dados operacionais.
 */

const DB_NAME = 'ctg_forecast_sager_cache_v1';
const STORE_NAME = 'snapshots';
const CHANNEL_NAME = 'ctg_forecast_sager_sync_v1';
const SCHEMA_VERSION = 1;
const MODEL_VERSION = 'adaptive-v1';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const HOUR_KEYS = ['HP', 'HS', 'HRD', 'HDCE', 'HDP', 'HDF', 'HEDP', 'HEDF'];

let memoryFallbackStore = new Map();
let memoryOnlyMode = false;
let broadcastChannel = null;

function getStorageKey(scopeKey) {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'local';
  return `${origin}::${scopeKey}`;
}

function openDatabase() {
  if (memoryOnlyMode || typeof indexedDB === 'undefined') {
    memoryOnlyMode = true;
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'storageKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        memoryOnlyMode = true;
        resolve(null);
      };
    } catch {
      memoryOnlyMode = true;
      resolve(null);
    }
  });
}

function isValidHoursBlock(block) {
  if (!block || typeof block !== 'object') return false;
  let sum = 0;
  for (const key of HOUR_KEYS) {
    const val = Number(block[key]);
    if (!Number.isFinite(val) || val < -1e-6) return false;
    if (key !== 'HP') sum += val;
  }
  return Math.abs(Number(block.HP) - sum) <= 1e-4;
}

/** Valida rigorosamente um snapshot lido do cache (cache é sempre tratado como não confiável). */
export function validateCachedSnapshot(snapshot, {
  expectedScopeKey = null,
  expectedPermissionScopeHash = null,
  expectedOfficialBaseMonth = null,
  allowedPlantIds = null,
  nowMs = Date.now()
} = {}) {
  if (!snapshot || typeof snapshot !== 'object') return { valid: false, reason: 'EMPTY' };
  if (snapshot.schemaVersion !== SCHEMA_VERSION) return { valid: false, reason: 'SCHEMA_MISMATCH' };
  if (snapshot.modelVersion !== MODEL_VERSION) return { valid: false, reason: 'MODEL_MISMATCH' };
  if (typeof snapshot.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(snapshot.month)) {
    return { valid: false, reason: 'INVALID_MONTH' };
  }
  if (typeof snapshot.cutoff !== 'string' || !snapshot.cutoff) {
    return { valid: false, reason: 'INVALID_CUTOFF' };
  }
  if (expectedScopeKey && snapshot.scopeKey !== expectedScopeKey) {
    return { valid: false, reason: 'SCOPE_USER_MISMATCH' };
  }
  if (expectedPermissionScopeHash && snapshot.permissionScopeHash !== expectedPermissionScopeHash) {
    return { valid: false, reason: 'PERMISSION_SCOPE_CHANGED' };
  }

  // Verifica TTL (expiração fixa a partir de createdAt, sem renovação silenciosa)
  const createdMs = Date.parse(snapshot.createdAt);
  const expiresMs = Date.parse(snapshot.expiresAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(expiresMs)) {
    return { valid: false, reason: 'INVALID_TIMESTAMPS' };
  }
  if (nowMs >= expiresMs || nowMs - createdMs > DEFAULT_TTL_MS + 60000) {
    return { valid: false, reason: 'EXPIRED' };
  }

  // Se a competência do snapshot já foi homologada na base oficial atual, invalida
  if (expectedOfficialBaseMonth && snapshot.month <= expectedOfficialBaseMonth) {
    return { valid: false, reason: 'COMPETENCE_HOMOLOGATED' };
  }

  if (!Array.isArray(snapshot.unitHours) || !snapshot.unitHours.length) {
    return { valid: false, reason: 'EMPTY_UNIT_HOURS' };
  }
  if (!Array.isArray(snapshot.mensal) || !snapshot.mensal.length) {
    return { valid: false, reason: 'EMPTY_MENSAL' };
  }

  const allowedSet = Array.isArray(allowedPlantIds) ? new Set(allowedPlantIds.map(Number)) : null;
  for (const unit of snapshot.unitHours) {
    if (!unit || typeof unit.cod_ceg !== 'string' || !Number.isFinite(Number(unit.ug))) {
      return { valid: false, reason: 'INVALID_UNIT_ENTRY' };
    }
    if (allowedSet && !allowedSet.has(Number(unit.plantId))) {
      return { valid: false, reason: 'UNAUTHORIZED_PLANT_IN_CACHE' };
    }
    if (!Number.isFinite(Number(unit.potencia_ug_mw)) || Number(unit.potencia_ug_mw) <= 0) {
      return { valid: false, reason: 'INVALID_UNIT_POWER' };
    }
    if (!isValidHoursBlock(unit.observed) || !isValidHoursBlock(unit.projected) || !isValidHoursBlock(unit.total)) {
      return { valid: false, reason: 'INVALID_UNIT_HOURS' };
    }
  }

  return { valid: true };
}

function notifyTabs(action, scopeKey) {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    if (!broadcastChannel) broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
    broadcastChannel.postMessage({ action, scopeKey, at: Date.now() });
  } catch {
    // Ignora navegadores sem suporte a BroadcastChannel
  }
}

export function subscribeSagerCacheSync(handler) {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    if (!broadcastChannel) broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
    const listener = (event) => {
      if (event?.data && typeof handler === 'function') handler(event.data);
    };
    broadcastChannel.addEventListener('message', listener);
    return () => broadcastChannel?.removeEventListener('message', listener);
  } catch {
    return () => {};
  }
}

export function isMemoryOnlyCache() {
  return memoryOnlyMode;
}

/** Grava exatamente um snapshot ativo por usuário/ambiente no IndexedDB (ou memória se indisponível). */
export async function saveSagerSnapshot(snapshot) {
  if (!snapshot?.scopeKey) throw new Error('Snapshot SAGER sem scopeKey.');
  const storageKey = getStorageKey(snapshot.scopeKey);
  const record = { ...snapshot, storageKey };
  memoryFallbackStore.set(storageKey, record);

  const db = await openDatabase();
  if (!db) {
    notifyTabs('updated', snapshot.scopeKey);
    return { persisted: false, memoryOnly: true };
  }

  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Falha ao gravar cache local.'));
      tx.onabort = () => reject(tx.error || new Error('Gravação no cache local abortada.'));
    });
    notifyTabs('updated', snapshot.scopeKey);
    return { persisted: true, memoryOnly: false };
  } catch {
    memoryOnlyMode = true;
    notifyTabs('updated', snapshot.scopeKey);
    return { persisted: false, memoryOnly: true };
  } finally {
    db.close();
  }
}

/** Lê o snapshot do usuário atual do cache local sem validar permissão (chamar validateCachedSnapshot após). */
export async function loadSagerSnapshot(scopeKey) {
  if (!scopeKey) return null;
  const storageKey = getStorageKey(scopeKey);
  const db = await openDatabase();
  if (!db) {
    return memoryFallbackStore.get(storageKey) || null;
  }

  try {
    const result = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(storageKey);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    if (result) memoryFallbackStore.set(storageKey, result);
    return result;
  } catch {
    return memoryFallbackStore.get(storageKey) || null;
  } finally {
    db.close();
  }
}

/** Remove o snapshot do usuário (ou limpa todo o store em logout/troca de conta). */
export async function clearSagerSnapshot(scopeKey = null) {
  if (scopeKey) {
    memoryFallbackStore.delete(getStorageKey(scopeKey));
  } else {
    memoryFallbackStore.clear();
  }

  const db = await openDatabase();
  if (!db) {
    notifyTabs('cleared', scopeKey);
    return;
  }

  try {
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      if (scopeKey) store.delete(getStorageKey(scopeKey));
      else store.clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignora falha de limpeza
  } finally {
    db.close();
    notifyTabs('cleared', scopeKey);
  }
}
