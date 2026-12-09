'use strict';
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { matchUnit, referenceDate, calculatePiFactor, buildManualHoursAdjustment } = require('./ugRealtimeModel');
const executeFile = promisify(execFile);
const root = path.resolve(__dirname, '../..');
const intervalMs = Math.max(15000, Math.min(300000, Number(process.env.PI_REALTIME_REFRESH_MS) || 30000));
const configTtlMs = Math.max(30000, Math.min(86400000, Number(process.env.PI_SQL_CONFIG_TTL_MS) || 900000));
const persistIntervalMs = Math.max(60000, Math.min(86400000, Number(process.env.PI_SQL_SYNC_INTERVAL_MS) || 3600000));
const factorDeltaThreshold = Math.max(0.00001, Math.min(0.1, Number(process.env.PI_SQL_FACTOR_DELTA) || 0.0001));
const horimeterDeltaThreshold = Math.max(0.01, Math.min(100, Number(process.env.PI_SQL_HORIMETER_DELTA) || 0.25));

let latest = null;
let latestSnapshot = null;
let inFlight = null;
let timer = null;
let attemptedAt = 0;
let lastCollectorSpawnAt = 0;
let cachedConfig = null;
let cachedConfigAt = 0;
let lastSqlPersistAt = 0;
const persistedByUnit = new Map();

function invalidateMppConfigCache() {
  cachedConfig = null;
  cachedConfigAt = 0;
  persistedByUnit.clear();
}

function hydratePersistedState(units = []) {
  persistedByUnit.clear();
  for (const unit of units) {
    persistedByUnit.set(unit.unitId, {
      factor: unit.fatorPi ?? null,
      horimeter: unit.horimetroAtual ?? null,
      hasBaseline: Boolean(unit.piBaseline)
    });
  }
}

function shouldPersistUnit({ prev, calculated, checkpointDue }) {
  if (!prev?.hasBaseline) return true;
  if (!checkpointDue) return false;
  const prevFactor = prev.factor;
  const factorChanged = prevFactor == null || Math.abs(calculated.factor - prevFactor) >= factorDeltaThreshold;
  const horChanged = calculated.horimeter != null
    && (prev.horimeter == null || Math.abs(calculated.horimeter - prev.horimeter) >= horimeterDeltaThreshold);
  return factorChanged || horChanged;
}

function ensureCollectorRunning() {
  if (process.env.PI_REALTIME_AUTOSTART === '0' || process.env.NODE_ENV === 'test') return;
  if (typeof spawn !== 'function') return;
  if (Date.now() - lastCollectorSpawnAt < 60000) return;
  lastCollectorSpawnAt = Date.now();
  try {
    const base = path.resolve(process.env.PI_REALTIME_DIR || path.join(root, 'Ajustes/pi_ug_realtime'));
    const python = process.env.PI_REALTIME_PYTHON || 'python';
    const child = spawn(python, ['-u', path.join(root, 'backend/scripts/piCollector.py'), '--base', base], {
      cwd: base,
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref?.();
    child.on?.('error', () => {});
  } catch {
    // Ambiente sem Python/PI AF SDK ou coletor já travado por collector.lock
  }
}
async function readSnapshot() {
  const base = path.resolve(process.env.PI_REALTIME_DIR || path.join(root, 'Ajustes/pi_ug_realtime'));
  const python = process.env.PI_REALTIME_PYTHON || 'python';
  const { stdout } = await executeFile(python, [path.join(root, 'backend/scripts/piRealtimeSnapshot.py'), '--base', base],
    { windowsHide: true, timeout: 10000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' });
  const snapshot = JSON.parse(stdout.replace(/^\uFEFF/, ''));
  if (!Array.isArray(snapshot.units) || snapshot.units.length > 1000) throw new Error('Snapshot PI inválido');
  return snapshot;
}
async function getConfigurationCached() {
  const now = Date.now();
  if (cachedConfig && (now - cachedConfigAt) < configTtlMs) {
    return cachedConfig;
  }
  const { getMppConfiguration } = require('../repositories/mppSchedulerRepository');
  const next = await getMppConfiguration();
  const cloned = { ...next, units: (next.units || []).map(u => ({ ...u })) };
  cachedConfig = cloned;
  cachedConfigAt = now;
  hydratePersistedState(cloned.units);
  return cloned;
}

async function collect({ forcePersist = false } = {}) {
  const { savePiReadings } = require('../repositories/ugRealtimeRepository');
  const configuration = await getConfigurationCached();
  let snapshot;
  let sourceError = null;
  try {
    snapshot = await readSnapshot();
    latestSnapshot = snapshot;
    if (snapshot?.connection && snapshot.connection !== 'live') ensureCollectorRunning();
  } catch {
    ensureCollectorRunning();
    sourceError = 'Não foi possível ler a coleta PI. Os últimos valores foram preservados.';
    snapshot = { units: [], connection: 'waiting', covered_until: null };
  }
  const now = Date.now();
  const checkpointDue = forcePersist || (now - lastSqlPersistAt) >= persistIntervalMs;
  const asOfIso = snapshot.covered_until != null
    ? new Date(Number(snapshot.covered_until) * 1000).toISOString().slice(0, 10)
    : new Date(now).toISOString().slice(0, 10);
  const updates = [];
  const persistedUnits = [];
  const units = configuration.units.map(unit => {
    const reading = matchUnit(unit, snapshot.units);
    const calculated = calculatePiFactor(unit, reading, snapshot);
    if (unit.modoCalculo === 'PI' && !calculated.issue) {
      const prev = persistedByUnit.get(unit.unitId);
      if (shouldPersistUnit({ prev, calculated, checkpointDue })) {
        const coveredAt = new Date(snapshot.covered_until * 1000).toISOString();
        updates.push({
          unitId: unit.unitId,
          factor: calculated.factor,
          horimeter: calculated.horimeter,
          baseline: JSON.stringify(calculated.baseline),
          configUpdatedAt: unit.factorVersion,
          coveredAt
        });
        persistedUnits.push({ unit, calculated, coveredAt });
      }
    }
    const previous = latest?.units.find(row => row.unitId === unit.unitId);
    return {
      unitId: unit.unitId, plantId: unit.plantId, plantName: unit.plantName,
      plantAcronym: unit.plantAcronym, complexName: unit.complexName || 'Sem polo',
      unitName: unit.unitName, powerMw: unit.powerMw, mode: unit.modoCalculo,
      tag: reading?.tag || unit.piTag || (sourceError ? previous?.tag : null), status: reading?.status || (sourceError ? previous?.status : null) || 'sem_dados',
      raw: reading?.raw || (sourceError ? previous?.raw : '') || '', stateSince: reading?.state_since ?? (sourceError ? previous?.stateSince : null) ?? null,
      seconds: reading?.seconds || (sourceError ? previous?.seconds : null) || null, reference: referenceDate(unit, asOfIso),
      factor: calculated.factor, factorSource: unit.modoCalculo === 'PI'
        ? (calculated.issue ? (unit.fatorPi != null ? 'PI preservado' : 'Manual inicial') : 'PI') : unit.fatorOrigem,
      factorIssue: calculated.issue, operatingHours: calculated.operatingHours,
      totalHours: calculated.totalHours, horimeter: calculated.horimeter ?? unit.horimetroAtual,
      piUpdatedAt: unit.piUpdatedAt, coveredUntil: reading ? snapshot.covered_until : (sourceError ? previous?.coveredUntil : null) ?? null
    };
  });
  if (updates.length) {
    await savePiReadings(updates);
    for (const { unit, calculated, coveredAt } of persistedUnits) {
      unit.piBaseline = calculated.baseline;
      unit.fatorPi = calculated.factor;
      unit.piUpdatedAt = coveredAt;
      if (calculated.horimeter != null) unit.horimetroAtual = calculated.horimeter;
      persistedByUnit.set(unit.unitId, {
        factor: calculated.factor,
        horimeter: calculated.horimeter ?? unit.horimetroAtual ?? null,
        hasBaseline: true
      });
    }
  }
  if (checkpointDue) lastSqlPersistAt = now;
  latest = {
    units,
    coveredUntil: sourceError ? latest?.coveredUntil ?? null : snapshot.covered_until,
    connection: sourceError ? 'stale' : snapshot.connection,
    refreshedAt: new Date(now).toISOString(),
    sourceError,
    refreshSeconds: intervalMs / 1000,
    sqlPersistIntervalSeconds: persistIntervalMs / 1000,
    lastSqlPersistAt: lastSqlPersistAt ? new Date(lastSqlPersistAt).toISOString() : null,
    staleAfter: Math.max(snapshot.stale_after || 15, intervalMs / 1000 + 15)
  };
  return latest;
}
function refresh({ forcePersist = false } = {}) {
  if (inFlight) return inFlight;
  if (!forcePersist && Date.now() - attemptedAt < intervalMs) return Promise.resolve(latest);
  attemptedAt = Date.now();
  inFlight = collect({ forcePersist }).catch(error => {
    console.error('[Fator Utilização UGs] Falha ao atualizar:', error.message || error.code || error.number || error.name);
    if (latest) return { ...latest, sourceError: 'Atualização indisponível. Os últimos valores foram preservados.' };
    return { units: [], connection: 'waiting', coveredUntil: null, refreshedAt: null,
      sourceError: 'Coleta indisponível. Verifique a configuração PI e a migração de Fator Utilização UGs.',
      refreshSeconds: intervalMs / 1000, staleAfter: 15 };
  }).then(result => { latest = result; return result; }).finally(() => { inFlight = null; });
  return inFlight;
}
async function flushRealtimeReadings() {
  if (inFlight) await inFlight.catch(() => null);
  return collect({ forcePersist: true });
}
function startRealtimeUpdates() {
  if (timer) return;
  void refresh();
  timer = setInterval(() => refresh(), intervalMs);
  timer.unref();
}
function stopRealtimeUpdates() { clearInterval(timer); timer = null; }
async function getRealtimeStatus(allowedPlantIds = null) {
  startRealtimeUpdates();
  const data = latest || await (inFlight || refresh());
  const allowed = allowedPlantIds == null ? null : new Set(allowedPlantIds.map(Number));
  const units = data.units.filter(unit => allowed == null || allowed.has(Number(unit.plantId)));
  const age = data.coveredUntil == null ? Infinity : Date.now() / 1000 - data.coveredUntil;
  return { ...data, units, connection: age > data.staleAfter ? (data.coveredUntil == null ? 'waiting' : 'stale') : data.connection };
}

/** Aplica ajuste manual de horas em uma UG, persiste no SQL e atualiza o estado em memória. */
async function adjustUnitHours(unitId, payload = {}, authUser = null) {
  const numericUnitId = Number(unitId);
  if (!Number.isInteger(numericUnitId) || numericUnitId < 1) {
    throw Object.assign(new Error('Unidade geradora inválida.'), { statusCode: 400 });
  }
  if (inFlight) await inFlight.catch(() => null);
  const configuration = await getConfigurationCached();
  const unit = (configuration.units || []).find(row => Number(row.unitId) === numericUnitId);
  if (!unit) {
    throw Object.assign(new Error('Unidade geradora não encontrada.'), { statusCode: 404 });
  }
  const snapshot = latestSnapshot || { units: [], connection: 'waiting', covered_until: null };
  const reading = matchUnit(unit, snapshot.units || []);
  const adjustment = buildManualHoursAdjustment(unit, payload, snapshot, reading);
  const { saveManualHoursAdjustment } = require('../repositories/ugRealtimeRepository');
  const actorId = authUser?.id != null && Number.isFinite(Number(authUser.id)) ? Number(authUser.id) : null;
  await saveManualHoursAdjustment({ ...adjustment, actorId });
  invalidateMppConfigCache();
  attemptedAt = 0;
  const refreshed = await collect({ forcePersist: false });
  const updatedUnit = refreshed.units.find(row => Number(row.unitId) === numericUnitId) || null;
  return { item: updatedUnit, adjustment };
}

module.exports = {
  getRealtimeStatus,
  adjustUnitHours,
  startRealtimeUpdates,
  stopRealtimeUpdates,
  readSnapshot,
  invalidateMppConfigCache,
  flushRealtimeReadings
};
