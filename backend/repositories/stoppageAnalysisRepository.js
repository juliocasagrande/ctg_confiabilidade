'use strict';

const { getPool, sql } = require('../config/database');
const { executiveCache, catalogCache } = require('../services/readCache');
const {
  normalizarEventoSql,
  agregarManutencoesMensal,
  calcularAuditoriaFranquias
} = require('../services/onsMaintenanceEngine');
const { loadSagerFranchiseConsumption } = require('./onsSyncRepository');

const MONTHS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const MONTHS_UPPER = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const SHUTDOWN_STATES = new Set(['DPR', 'DUR', 'DEM', 'DAU', 'DCA']);
const VALID_SOURCES = new Set(['integrated', 'sager', 'planned']);

const SAGER_TYPE_CATALOG = Object.freeze([
  { id: 'DPR', label: 'DPR · Programada (SAGER)', group: 'sager' },
  { id: 'DUR', label: 'DUR · Urgência (SAGER)', group: 'sager' },
  { id: 'DEM', label: 'DEM · Emergência (SAGER)', group: 'sager' },
  { id: 'DAU', label: 'DAU · Automático (SAGER)', group: 'sager' },
  { id: 'DCA', label: 'DCA · Nec. Agente (SAGER)', group: 'sager' },
  { id: 'HEDF', label: 'HEDF · Restrição Forçada', group: 'sager' },
  { id: 'HEDP', label: 'HEDP · Restrição Prog.', group: 'sager' }
]);

const PLAN_TYPE_LABELS = Object.freeze({
  MPP0: 'MPP0 · Prev. Nível 0',
  MPP1: 'MPP1 · Prev. Nível 1',
  MPP2: 'MPP2 · Prev. Nível 2',
  MOD: 'MOD · Modernização',
  MPAIE: 'MPAIE · Condição / Insp.',
  'C. PROG': 'C. PROG · Corret. Prog.',
  CORR: 'CORR · Corret. Imediata',
  CSEG: 'CSEG · Cond. Segurança',
  PRED: 'PRED · Preditiva',
  BS: 'BS · Black Start'
});

function round(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  const r = Math.round(n * f) / f;
  return Math.abs(r) < 1e-9 ? 0 : r;
}

function pct(num, den, digits = 1) {
  const a = Number(num);
  const b = Number(den);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
  return round((a / b) * 100, digits);
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function toIsoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function toIsoDateTime(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 16);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? round((sorted[mid - 1] + sorted[mid]) / 2, 2)
    : round(sorted[mid], 2);
}

function daysInYear(year) {
  return ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 366 : 365;
}

function hoursInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate() * 24;
}

function parseIntList(values, label) {
  const list = Array.isArray(values) ? values : (values != null && values !== '' ? [values] : []);
  const out = [];
  for (const raw of list) {
    for (const part of String(raw ?? '').split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      if (!/^\d+$/.test(clean)) {
        throw Object.assign(new Error(`Filtro ${label} inválido.`), { statusCode: 400 });
      }
      const n = Number(clean);
      if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) {
        throw Object.assign(new Error(`Filtro ${label} inválido.`), { statusCode: 400 });
      }
      out.push(n);
    }
  }
  return [...new Set(out)];
}

function parseStringList(values) {
  const list = Array.isArray(values) ? values : (values != null && values !== '' ? [values] : []);
  const out = [];
  for (const raw of list) {
    const clean = String(raw ?? '').trim();
    if (clean) out.push(clean);
  }
  return [...new Set(out)];
}

/**
 * Classifica um registro de PERF_ONS_SAGER_PARAMETROS para a Análise de Paradas.
 * Separa rigorosamente expurgos de paradas (GIM/GIS/GMT/GIC/GRB sobre paradas)
 * de conveniência operativa (DCO/NOR) e queda útil (GRE).
 */
function classifySagerStoppage(row) {
  const estado = String(row.estado || '').trim().toUpperCase();
  const condicao = String(row.condicao || '').trim().toUpperCase();
  const origem = String(row.origem || '').trim().toUpperCase();
  const hdp = Math.max(0, Number(row.hdp) || 0);
  const hedp = Math.max(0, Number(row.hedp) || 0);
  const hdf = Math.max(0, Number(row.hdf) || 0);
  const hedf = Math.max(0, Number(row.hedf) || 0);
  const hrd = Math.max(0, Number(row.hrd) || 0);
  const hdce = Math.max(0, Number(row.hdce) || 0);

  const isShutdown = SHUTDOWN_STATES.has(estado);
  const isRestriction = !isShutdown && (condicao === 'RFO' || condicao === 'RPR' || hedf > 0 || hedp > 0);
  // Ignora DCO/NOR (conveniência operativa) e GRE (queda útil) quando não há HDP/HDF/HEDP/HEDF.
  if (!isShutdown && !isRestriction) return null;
  if (isRestriction && (hedf + hedp) <= 0) return null;

  let typeCode = estado;
  if (!isShutdown) {
    typeCode = hedf >= hedp ? 'HEDF' : 'HEDP';
  }

  // Expurgo de parada: HRD apenas em estados de desligamento (DPR/DUR/DEM/DAU/DCA) + HDCE (GRB)
  const expurgoHrd = isShutdown ? hrd : 0;
  const expurgoHdce = hdce;
  const expurgo = expurgoHrd + expurgoHdce;

  const liquido = hdp + hedp + hdf + hedf;
  const bruto = liquido + expurgo;
  const startMs = row.inicio ? new Date(row.inicio).getTime() : NaN;
  const endMs = row.termino ? new Date(row.termino).getTime() : NaN;
  const rawDurationHours = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
    ? (endMs - startMs) / 3600000
    : bruto;
  const durationHours = isShutdown ? (bruto > 0 ? bruto : rawDurationHours) : liquido;
  if (durationHours <= 0 && bruto <= 0) return null;

  let nature = 'scheduled';
  if (estado === 'DUR') nature = 'urgency';
  else if (estado === 'DAU' || estado === 'DEM' || typeCode === 'HEDF') nature = 'forced';

  const powerMw = Math.max(0, Number(row.powerMw) || 0);
  const year = Number(row.ano) || (Number.isFinite(startMs) ? new Date(startMs).getUTCFullYear() : 0);
  const month = Number(row.mes) || (Number.isFinite(startMs) ? new Date(startMs).getUTCMonth() + 1 : 0);
  const ym = `${year}-${String(month).padStart(2, '0')}`;

  return {
    ugId: Number(row.ugId),
    unitName: String(row.unitName || '').trim(),
    plantId: Number(row.plantId),
    plantName: String(row.plantName || '').trim(),
    plantAcronym: String(row.plantAcronym || '').trim(),
    complexName: String(row.complexName || '').trim(),
    powerMw,
    numeroOns: String(row.numeroOns || '').trim(),
    inicio: row.inicio,
    termino: row.termino,
    startMs,
    endMs,
    year,
    month,
    ym,
    estado,
    condicao,
    origem,
    typeCode,
    nature,
    isShutdown,
    hdp,
    hedp,
    hdf,
    hedf,
    expurgoHrd,
    expurgoHdce,
    expurgo,
    liquido,
    bruto,
    durationHours,
    mwhLiquid: liquido * powerMw,
    mwhBruto: bruto * powerMw,
    mwhExpurgo: expurgo * powerMw,
    // Enriquecimento opcional de PERF_DESLIG_FORCADO
    forcedId: row.forcedId != null ? Number(row.forcedId) : null,
    countedCtg: row.countedCtg === true || row.countedCtg === 1,
    validated: Boolean(row.validated),
    systemName: String(row.systemName || '').trim(),
    equipmentName: String(row.equipmentName || '').trim(),
    rootCauseName: String(row.rootCauseName || '').trim(),
    occurrence: String(row.occurrence || '').trim(),
    ropNumber: String(row.ropNumber || '').trim()
  };
}

/**
 * Calcula o indicador "Desligamentos emergência e urgência / total de desligamentos"
 * em duração (h) e em quantidade, deduplicando eventos que cruzam virada de mês.
 */
function computeEmergencyUrgencyStats(sagerRows) {
  const shutdownRows = (sagerRows || [])
    .filter((r) => r && r.isShutdown && SHUTDOWN_STATES.has(r.estado))
    .sort((a, b) => (a.ugId - b.ugId) || (a.startMs - b.startMs));

  const distinctEvents = [];
  const lastByUgState = new Map();

  for (const row of shutdownRows) {
    const key = `${row.ugId}|${row.estado}`;
    const prev = lastByUgState.get(key);
    const sameOns = Boolean(prev && row.numeroOns && prev.numeroOns && row.numeroOns === prev.numeroOns);
    const contiguous = Boolean(
      prev && Number.isFinite(prev.endMs) && Number.isFinite(row.startMs)
      && Math.abs(row.startMs - prev.endMs) <= 120000
    );

    if (prev && (sameOns || contiguous)) {
      prev.endMs = Math.max(prev.endMs || 0, row.endMs || 0);
      prev.termino = row.termino || prev.termino;
      prev.durationHours += row.durationHours;
      prev.liquido += row.liquido;
      prev.expurgo += row.expurgo;
      prev.hdp += row.hdp;
      prev.hdf += row.hdf;
      prev.mwhLiquid += row.mwhLiquid;
      prev.mwhBruto += row.mwhBruto;
      if (!prev.systemName && row.systemName) prev.systemName = row.systemName;
      if (!prev.rootCauseName && row.rootCauseName) prev.rootCauseName = row.rootCauseName;
      if (!prev.occurrence && row.occurrence) prev.occurrence = row.occurrence;
      if (!prev.forcedId && row.forcedId) prev.forcedId = row.forcedId;
      prev.validated = prev.validated || row.validated;
      prev.countedCtg = prev.countedCtg || row.countedCtg;
    } else {
      const ev = { ...row };
      distinctEvents.push(ev);
      lastByUgState.set(key, ev);
    }
  }

  const breakdown = {
    DEM: { state: 'DEM', label: 'Emergência (DEM)', count: 0, hours: 0, liquidHours: 0 },
    DUR: { state: 'DUR', label: 'Urgência (DUR)', count: 0, hours: 0, liquidHours: 0 },
    DAU: { state: 'DAU', label: 'Automático (DAU)', count: 0, hours: 0, liquidHours: 0 },
    DPR: { state: 'DPR', label: 'Programada (DPR)', count: 0, hours: 0, liquidHours: 0 },
    DCA: { state: 'DCA', label: 'Nec. Agente (DCA)', count: 0, hours: 0, liquidHours: 0 }
  };

  for (const ev of distinctEvents) {
    const b = breakdown[ev.estado];
    if (!b) continue;
    b.count += 1;
    b.hours += ev.durationHours;
    b.liquidHours += ev.liquido;
  }

  // Série mensal de Emergência+Urgência / Total (duração por mês real + contagem por mês de início do evento)
  const monthlyMap = new Map();
  const ensureMonth = (ym) => {
    if (!monthlyMap.has(ym)) {
      monthlyMap.set(ym, {
        ym,
        emUrgHours: 0,
        totalHours: 0,
        emUrgCount: 0,
        totalCount: 0,
        demHours: 0,
        durHours: 0,
        demCount: 0,
        durCount: 0
      });
    }
    return monthlyMap.get(ym);
  };

  for (const row of shutdownRows) {
    const m = ensureMonth(row.ym);
    m.totalHours += row.durationHours;
    if (row.estado === 'DEM' || row.estado === 'DUR') {
      m.emUrgHours += row.durationHours;
      if (row.estado === 'DEM') m.demHours += row.durationHours;
      else m.durHours += row.durationHours;
    }
  }
  for (const ev of distinctEvents) {
    const m = ensureMonth(ev.ym);
    m.totalCount += 1;
    if (ev.estado === 'DEM' || ev.estado === 'DUR') {
      m.emUrgCount += 1;
      if (ev.estado === 'DEM') m.demCount += 1;
      else m.durCount += 1;
    }
  }

  const emergencyUrgencyHours = breakdown.DEM.hours + breakdown.DUR.hours;
  const totalShutdownHours = Object.values(breakdown).reduce((s, b) => s + b.hours, 0);
  const emergencyUrgencyCount = breakdown.DEM.count + breakdown.DUR.count;
  const totalShutdownCount = distinctEvents.length;

  const byPlantMap = new Map();
  for (const ev of distinctEvents) {
    if (!byPlantMap.has(ev.plantId)) {
      byPlantMap.set(ev.plantId, { emUrgHours: 0, totalHours: 0, emUrgCount: 0, totalCount: 0 });
    }
    const p = byPlantMap.get(ev.plantId);
    p.totalHours += ev.durationHours;
    p.totalCount += 1;
    if (ev.estado === 'DEM' || ev.estado === 'DUR') {
      p.emUrgHours += ev.durationHours;
      p.emUrgCount += 1;
    }
  }

  return {
    durationPct: pct(emergencyUrgencyHours, totalShutdownHours, 1),
    countPct: pct(emergencyUrgencyCount, totalShutdownCount, 1),
    emergencyUrgencyHours: round(emergencyUrgencyHours, 2),
    totalShutdownHours: round(totalShutdownHours, 2),
    emergencyUrgencyCount,
    totalShutdownCount,
    breakdown: Object.values(breakdown).map((b) => ({
      ...b,
      hours: round(b.hours, 2),
      liquidHours: round(b.liquidHours, 2)
    })),
    monthlyMap,
    byPlantMap,
    distinctEvents
  };
}

/**
 * Calcula o pico de simultaneidade (máx. UGs e MW parados ao mesmo tempo)
 * geral e por mês via sweep-line de intervalos [startMs, endMs].
 */
function computeSimultaneity(intervals) {
  const clean = (intervals || []).filter(
    (iv) => iv && Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs
  );
  if (!clean.length) {
    return { peakSimultaneousUnits: 0, peakSimultaneousMw: 0, peakTimestamp: null, byMonth: new Map() };
  }

  function sweep(list) {
    const pts = [];
    for (const iv of list) {
      pts.push({ t: iv.startMs, delta: 1, ugId: iv.ugId, mw: Math.max(0, Number(iv.powerMw) || 0) });
      pts.push({ t: iv.endMs, delta: -1, ugId: iv.ugId, mw: Math.max(0, Number(iv.powerMw) || 0) });
    }
    // Em empates de timestamp, fecha intervalos (-1) antes de abrir novos (+1)
    pts.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));

    const activeCountByUg = new Map();
    const mwByUg = new Map();
    let curUnits = 0;
    let curMw = 0;
    let peakUnits = 0;
    let peakMw = 0;
    let peakTs = null;

    for (const pt of pts) {
      const prev = activeCountByUg.get(pt.ugId) || 0;
      const next = Math.max(0, prev + pt.delta);
      activeCountByUg.set(pt.ugId, next);
      if (prev === 0 && next > 0) {
        curUnits += 1;
        mwByUg.set(pt.ugId, pt.mw);
        curMw += pt.mw;
      } else if (prev > 0 && next === 0) {
        curUnits = Math.max(0, curUnits - 1);
        curMw = Math.max(0, curMw - (mwByUg.get(pt.ugId) || 0));
        mwByUg.delete(pt.ugId);
      }
      if (curMw > peakMw || (curMw === peakMw && curUnits > peakUnits)) {
        peakMw = curMw;
        peakUnits = Math.max(peakUnits, curUnits);
        peakTs = pt.t;
      } else if (curUnits > peakUnits) {
        peakUnits = curUnits;
      }
    }
    return {
      peakUnits,
      peakMw: round(peakMw, 1),
      peakTimestamp: peakTs ? new Date(peakTs).toISOString().slice(0, 16) : null
    };
  }

  const overall = sweep(clean);
  const byMonthGroups = new Map();
  for (const iv of clean) {
    const startD = new Date(iv.startMs);
    const endD = new Date(iv.endMs - 1);
    let y = startD.getUTCFullYear();
    let m = startD.getUTCMonth() + 1;
    const endY = endD.getUTCFullYear();
    const endM = endD.getUTCMonth() + 1;
    while (y < endY || (y === endY && m <= endM)) {
      const mStart = Date.UTC(y, m - 1, 1);
      const mEnd = Date.UTC(y, m, 1);
      const s = Math.max(iv.startMs, mStart);
      const e = Math.min(iv.endMs, mEnd);
      if (e > s) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        if (!byMonthGroups.has(ym)) byMonthGroups.set(ym, []);
        byMonthGroups.get(ym).push({ startMs: s, endMs: e, ugId: iv.ugId, powerMw: iv.powerMw });
      }
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
  }

  const byMonth = new Map();
  for (const [ym, group] of byMonthGroups.entries()) {
    byMonth.set(ym, sweep(group));
  }

  return {
    peakSimultaneousUnits: overall.peakUnits,
    peakSimultaneousMw: overall.peakMw,
    peakTimestamp: overall.peakTimestamp,
    byMonth
  };
}

/**
 * Calcula aderência ao cronograma comparando revisão inicial (IDX = 1) vs revisão atual (IDX = MAX).
 */
function computeAdherenceStats(rows) {
  const summary = {
    totalPlans: 0,
    executedCount: 0,
    rescheduledCount: 0,
    canceledCount: 0,
    inProgressCount: 0,
    overrunCount: 0,
    reducedCount: 0,
    onTimeDurationCount: 0,
    delayedStartCount: 0,
    earlyStartCount: 0,
    plannedDaysBase: 0,
    executedDays: 0,
    durationDeviationDays: 0,
    durationDeviationPct: null,
    rescheduledPct: null,
    executionRatePct: null
  };

  const byTypeMap = new Map();
  const byPlantMap = new Map();

  const ensureBucket = (map, key, label) => {
    if (!map.has(key)) {
      map.set(key, {
        key,
        label,
        totalPlans: 0,
        executedCount: 0,
        rescheduledCount: 0,
        canceledCount: 0,
        overrunCount: 0,
        plannedDaysBase: 0,
        executedDays: 0
      });
    }
    return map.get(key);
  };

  for (const r of rows || []) {
    const statusNorm = normalizeText(r.currentStatus);
    const type = String(r.type || 'OUTROS').trim().toUpperCase();
    const plantKey = String(r.plantId);
    const plantLabel = String(r.plantName || r.plantAcronym || '').trim();
    const tBucket = ensureBucket(byTypeMap, type, type);
    const pBucket = ensureBucket(byPlantMap, plantKey, plantLabel);

    if (statusNorm.startsWith('cancelad')) {
      summary.canceledCount += 1;
      tBucket.canceledCount += 1;
      pBucket.canceledCount += 1;
      continue;
    }

    summary.totalPlans += 1;
    tBucket.totalPlans += 1;
    pBucket.totalPlans += 1;

    const baseDays = Math.max(0, Number(r.baseDays) || 0);
    const curDays = Math.max(0, Number(r.currentDays) || 0);
    const wasRescheduled = Number(r.revisionCount) > 1 || statusNorm.includes('reprog') || Number(r.rescheduledStates) > 0;
    if (wasRescheduled) {
      summary.rescheduledCount += 1;
      tBucket.rescheduledCount += 1;
      pBucket.rescheduledCount += 1;
    }
    if (statusNorm === 'em andamento') summary.inProgressCount += 1;

    if (statusNorm === 'executado') {
      summary.executedCount += 1;
      summary.plannedDaysBase += baseDays;
      summary.executedDays += curDays;
      tBucket.executedCount += 1;
      tBucket.plannedDaysBase += baseDays;
      tBucket.executedDays += curDays;
      pBucket.executedCount += 1;
      pBucket.plannedDaysBase += baseDays;
      pBucket.executedDays += curDays;

      const diffDays = curDays - baseDays;
      if (diffDays > 0.05) {
        summary.overrunCount += 1;
        tBucket.overrunCount += 1;
        pBucket.overrunCount += 1;
      } else if (diffDays < -0.05) {
        summary.reducedCount += 1;
      } else {
        summary.onTimeDurationCount += 1;
      }

      const baseStart = r.baseStart ? new Date(r.baseStart).getTime() : NaN;
      const curStart = r.currentStart ? new Date(r.currentStart).getTime() : NaN;
      if (Number.isFinite(baseStart) && Number.isFinite(curStart)) {
        const diffStartDays = (curStart - baseStart) / 86400000;
        if (diffStartDays > 0.5) summary.delayedStartCount += 1;
        else if (diffStartDays < -0.5) summary.earlyStartCount += 1;
      }
    }
  }

  summary.plannedDaysBase = round(summary.plannedDaysBase, 1);
  summary.executedDays = round(summary.executedDays, 1);
  summary.durationDeviationDays = round(summary.executedDays - summary.plannedDaysBase, 1);
  summary.durationDeviationPct = summary.plannedDaysBase > 0
    ? round(((summary.executedDays - summary.plannedDaysBase) / summary.plannedDaysBase) * 100, 1)
    : null;
  summary.rescheduledPct = pct(summary.rescheduledCount, summary.totalPlans, 1);
  summary.executionRatePct = pct(summary.executedCount, summary.totalPlans, 1);

  const finalize = (map) => [...map.values()]
    .filter((b) => b.executedCount > 0 || b.totalPlans > 0)
    .map((b) => ({
      ...b,
      plannedDaysBase: round(b.plannedDaysBase, 1),
      executedDays: round(b.executedDays, 1),
      deviationDays: round(b.executedDays - b.plannedDaysBase, 1),
      deviationPct: b.plannedDaysBase > 0 ? round(((b.executedDays - b.plannedDaysBase) / b.plannedDaysBase) * 100, 1) : null,
      rescheduledPct: pct(b.rescheduledCount, b.totalPlans, 1)
    }))
    .sort((a, b) => (b.executedDays + b.plannedDaysBase) - (a.executedDays + a.plannedDaysBase));

  return {
    summary,
    byType: finalize(byTypeMap),
    byPlant: finalize(byPlantMap)
  };
}

/** Catálogo cacheado de polos, UHEs, UGs, tipos e anos disponíveis respeitando RBAC. */
async function loadStoppageCatalog(pool, allowedPlantIds) {
  const scope = allowedPlantIds == null ? null : [...new Set(allowedPlantIds.map(Number))].sort((a, b) => a - b);
  return catalogCache.get(`stoppage-analysis:catalog:${JSON.stringify(scope)}`, async () => {
    const res = await pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), scope == null ? null : JSON.stringify(scope))
      .query(`
        SELECT U.UP_COD AS id,
          LTRIM(RTRIM(U.NOME)) AS name,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
          LTRIM(RTRIM(U.SIGLA)) AS acronym,
          LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
          U.ORDEM AS sortOrder,
          ISNULL(U.NR_UGS_ONS, 0) AS nrUgsOns,
          CAST(ISNULL(COALESCE(U.POTENCIA_ONS, U.POTENCIA), 0) AS float) AS powerMw
        FROM dbo.ENG_UHES U
        WHERE U.ATIVO = 1
          AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY U.ORDEM, U.NOME_CURTO;

        SELECT
          A.ATIVO_UHE_ID AS id,
          A.UHE_ID AS plantId,
          LTRIM(RTRIM(A.NOME)) AS name,
          CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw
        FROM dbo.ENG_ATIVOS_UHE A
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
        LEFT JOIN dbo.ENG_UG_ONS_NAME O ON O.ATIVO_UHE_ID = A.ATIVO_UHE_ID
        LEFT JOIN dbo.ENG_UGS G ON G.UG_COD = A.ATIVO_UHE_ID
        WHERE A.ATIVO_ID = 171
          AND (O.ATIVO_UHE_ID IS NOT NULL OR ISNULL(U.NR_UGS_ONS, 0) = 0)
          AND (@allowedPlants IS NULL OR A.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY U.ORDEM, A.NOME, A.ATIVO_UHE_ID;

        SELECT DISTINCT LTRIM(RTRIM(TIPO)) AS code, LTRIM(RTRIM(COALESCE(TIPO_DESCRICAO, TIPO))) AS description
        FROM dbo.PLAN_MANUTENCAO_TIPOS
        WHERE LTRIM(RTRIM(TIPO)) NOT IN ('HDF', 'HEDF')
        ORDER BY code;

        SELECT DISTINCT YEAR(INICIO) AS yr
        FROM dbo.PERF_ONS_SAGER_PARAMETROS
        WHERE INICIO >= '2014-01-01'
        UNION
        SELECT DISTINCT ANO AS yr
        FROM dbo.vPLAN_MANUTENCAO_UGS
        WHERE PLANO = 'Sim' AND ANO BETWEEN 2020 AND 2035;

        SELECT MAX(TERMINO) AS lastSagerDate
        FROM dbo.PERF_ONS_SAGER_PARAMETROS
        WHERE TERMINO <= DATEADD(DAY, 1, SYSDATETIME());
      `);

    const plants = res.recordsets[0].map((r) => ({
      id: Number(r.id),
      name: r.name,
      shortName: r.shortName,
      acronym: r.acronym,
      complexName: r.complexName,
      sortOrder: Number(r.sortOrder) || 999,
      nrUgsOns: Number(r.nrUgsOns) || 0,
      powerMw: Number(r.powerMw) || 0
    }));

    const units = res.recordsets[1].map((r) => ({
      id: Number(r.id),
      plantId: Number(r.plantId),
      name: r.name,
      powerMw: Number(r.powerMw) || 0
    }));

    const planTypes = res.recordsets[2].map((r) => {
      const code = String(r.code || '').toUpperCase();
      return {
        id: code,
        label: PLAN_TYPE_LABELS[code] || `${code} · ${r.description}`,
        group: 'planned'
      };
    });
    const types = [...SAGER_TYPE_CATALOG, ...planTypes];

    const years = res.recordsets[3]
      .map((r) => Number(r.yr))
      .filter((y) => Number.isInteger(y) && y >= 2014 && y <= 2035)
      .sort((a, b) => b - a);

    const lastSagerRaw = res.recordsets[4][0]?.lastSagerDate || null;
    const lastSagerDate = toIsoDate(lastSagerRaw);
    const lastSagerYm = lastSagerDate ? lastSagerDate.slice(0, 7) : null;

    return { plants, units, types, years, lastSagerDate, lastSagerYm };
  });
}

/**
 * Monta o payload completo da tela "Análise de Paradas" (Programadas + Forçadas + Aderência + ONS).
 */
async function getStoppageAnalysis(rawFilters = {}) {
  const pool = await getPool();
  const catalog = await loadStoppageCatalog(pool, rawFilters.allowedPlantIds);

  const nowYear = new Date().getFullYear();
  const availableYears = catalog.years.length ? catalog.years : [nowYear];
  const minYear = Math.min(...availableYears);
  const maxYear = Math.max(...availableYears);

  const reqStart = Number(rawFilters.startYear);
  const reqEnd = Number(rawFilters.endYear);
  const reqLegacy = Number(rawFilters.year);
  let startYear = Number.isInteger(reqStart) && reqStart >= minYear && reqStart <= maxYear ? reqStart : null;
  let endYear = Number.isInteger(reqEnd) && reqEnd >= minYear && reqEnd <= maxYear ? reqEnd : null;
  if (startYear === null && endYear === null) {
    const fallback = Number.isInteger(reqLegacy) && reqLegacy >= minYear && reqLegacy <= maxYear ? reqLegacy : nowYear;
    startYear = fallback;
    endYear = fallback;
  } else {
    startYear = startYear ?? endYear;
    endYear = endYear ?? startYear;
  }
  if (startYear > endYear) [startYear, endYear] = [endYear, startYear];

  const sourceRaw = String(rawFilters.source || 'integrated').trim().toLowerCase();
  const source = VALID_SOURCES.has(sourceRaw) ? sourceRaw : 'integrated';

  const complexes = [...new Set(catalog.plants.map((p) => p.complexName).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const reqComplexes = parseStringList(rawFilters.complexes ?? rawFilters.complex);
  const selectedComplexes = complexes.filter((c) => reqComplexes.includes(c));
  const complexSet = new Set(selectedComplexes);

  const reqPlantIds = parseIntList(rawFilters.plantIds ?? rawFilters.plant, 'UHE');
  const plantsByComplex = complexSet.size
    ? catalog.plants.filter((p) => complexSet.has(p.complexName))
    : catalog.plants;
  const reqPlantSet = new Set(reqPlantIds);
  const targetPlants = reqPlantSet.size
    ? plantsByComplex.filter((p) => reqPlantSet.has(p.id))
    : plantsByComplex;
  const targetPlantIds = targetPlants.map((p) => p.id);
  const targetPlantSet = new Set(targetPlantIds);

  const reqUnitIds = parseIntList(rawFilters.unitIds ?? rawFilters.unit, 'UG');
  const unitsByPlants = catalog.units.filter((u) => targetPlantSet.has(u.plantId));
  const reqUnitSet = new Set(reqUnitIds);
  const targetUnits = reqUnitSet.size
    ? unitsByPlants.filter((u) => reqUnitSet.has(u.id))
    : unitsByPlants;
  const targetUnitIds = targetUnits.map((u) => u.id);

  const allTypeIds = catalog.types.map((t) => t.id);
  const allTypeSet = new Set(allTypeIds);
  const reqTypes = parseStringList(rawFilters.types ?? rawFilters.type).map((t) => t.toUpperCase());
  const hasExplicitTypeFilter = String(rawFilters.typesFiltered || '') === '1' || reqTypes.length > 0;
  const selectedTypes = hasExplicitTypeFilter
    ? reqTypes.filter((t) => allTypeSet.has(t))
    : allTypeIds;
  const selectedTypeSet = new Set(selectedTypes);

  const search = String(rawFilters.search || '').trim().slice(0, 120);
  const searchTerms = normalizeText(search).split(/\s+/).filter(Boolean);

  const filtersResponse = {
    startYear,
    endYear,
    availableYears,
    source,
    complexes,
    selectedComplexes,
    plants: catalog.plants.map(({ id, name, shortName, acronym, complexName }) => ({
      id, name, shortName, acronym, complexName
    })),
    selectedPlantIds: reqPlantSet.size ? targetPlantIds : [],
    units: catalog.units.map(({ id, plantId, name }) => ({ id, plantId, name })),
    selectedUnitIds: reqUnitSet.size ? targetUnitIds : [],
    types: catalog.types,
    selectedTypes,
    search,
    lastSagerDate: catalog.lastSagerDate,
    lastSagerYm: catalog.lastSagerYm
  };

  if (!targetPlantIds.length || !targetUnitIds.length) {
    return buildEmptyResponse(filtersResponse);
  }

  const periodStart = new Date(Date.UTC(startYear, 0, 1));
  const periodEnd = new Date(Date.UTC(endYear + 1, 0, 1));

  // Cache da consulta SQL base (sem search/type para que filtros de texto e tipo sejam instantâneos)
  const rawCacheKey = `stoppage-analysis:raw:v1:${startYear}:${endYear}:${targetPlantIds.join(',')}:${reqUnitSet.size ? targetUnitIds.join(',') : 'ALL'}`;
  const rawData = await executiveCache.get(rawCacheKey, async () => {
    const req = pool.request()
      .input('periodStart', sql.DateTime, periodStart)
      .input('periodEnd', sql.DateTime, periodEnd)
      .input('plantIdsJson', sql.NVarChar(sql.MAX), JSON.stringify(targetPlantIds))
      .input('unitIdsJson', sql.NVarChar(sql.MAX), reqUnitSet.size ? JSON.stringify(targetUnitIds) : null);

    const [sqlRes, sagerFranquias] = await Promise.all([
      req.query(`
        -- 1. Paradas e restrições SAGER no período
        SELECT
          P.ATIVO_UHE_ID AS ugId,
          LTRIM(RTRIM(A.NOME)) AS unitName,
          U.UP_COD AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS plantName,
          LTRIM(RTRIM(U.SIGLA)) AS plantAcronym,
          LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
          CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw,
          LTRIM(RTRIM(COALESCE(P.NUMERO_ONS, ''))) AS numeroOns,
          P.INICIO AS inicio,
          P.TERMINO AS termino,
          YEAR(P.INICIO) AS ano,
          MONTH(P.INICIO) AS mes,
          LTRIM(RTRIM(COALESCE(P.ESTADO, ''))) AS estado,
          LTRIM(RTRIM(COALESCE(P.CONDICAO, ''))) AS condicao,
          LTRIM(RTRIM(COALESCE(P.ORIGEM, ''))) AS origem,
          ISNULL(P.HDP, 0) AS hdp,
          ISNULL(P.HEDP, 0) AS hedp,
          ISNULL(P.HDF, 0) AS hdf,
          ISNULL(P.HEDF, 0) AS hedf,
          ISNULL(P.HRD, 0) AS hrd,
          ISNULL(P.HDCE, 0) AS hdce,
          DF.forcedId,
          DF.countedCtg,
          DF.validated,
          DF.systemName,
          DF.equipmentName,
          DF.rootCauseName,
          DF.occurrence,
          DF.ropNumber
        FROM dbo.PERF_ONS_SAGER_PARAMETROS P
        INNER JOIN dbo.ENG_ATIVOS_UHE A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID
        INNER JOIN OPENJSON(@plantIdsJson) TP ON CONVERT(int, TP.value) = U.UP_COD
        LEFT JOIN dbo.ENG_UGS G ON G.UG_COD = P.ATIVO_UHE_ID
        OUTER APPLY (
          SELECT TOP (1)
            F.ID AS forcedId,
            F.CONTABILIZADO_CTG AS countedCtg,
            CASE WHEN ISNULL(F.CAUSA_RAIZ_TIPO_ID, 0) > 0 AND ISNULL(F.SISTEMA_ID, 0) > 0
                  AND ISNULL(F.EQUIPAMENTO_ID, 0) > 0 AND ISNULL(F.MODO_FALHA_ID, 0) > 0
                 THEN 1 ELSE 0 END AS validated,
            ISNULL(S.SISTEMA_PT, '') AS systemName,
            ISNULL(EQ.EQUIPAMENTO_PT, '') AS equipmentName,
            ISNULL(CR.CAUSA_RAIZ_TIPO_PT, '') AS rootCauseName,
            ISNULL(F.OCORRENCIA, '') AS occurrence,
            ISNULL(F.ROP_NUMERO, '') AS ropNumber
          FROM dbo.PERF_DESLIG_FORCADO F
          LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS S ON S.SISTEMA_ID = F.SISTEMA_ID
          LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ ON EQ.ID = F.EQUIPAMENTO_ID
          LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ CR ON CR.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
          WHERE F.ATIVO_UHE_ID = P.ATIVO_UHE_ID
            AND P.NUMERO_ONS IS NOT NULL AND P.NUMERO_ONS <> ''
            AND F.SAGER_NR = P.NUMERO_ONS
          ORDER BY F.ID DESC
        ) DF
        WHERE P.INICIO >= @periodStart AND P.INICIO < @periodEnd
          AND (@unitIdsJson IS NULL OR P.ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIdsJson)))
          AND (
            LTRIM(RTRIM(P.ESTADO)) IN ('DPR', 'DUR', 'DEM', 'DAU', 'DCA')
            OR (LTRIM(RTRIM(P.CONDICAO)) IN ('RFO', 'RPR') AND (ISNULL(P.HEDF, 0) > 0 OR ISNULL(P.HEDP, 0) > 0))
          )
        ORDER BY P.INICIO DESC;

        -- 2. Intervenções programadas do Plano no período (para ONS, catálogo e projeção futura)
        SELECT
          P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG, P.[UG PRINCIPAL] AS ugPrincipal, P.POTENCIA,
          P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO, P.DESCRICAO, P.DESCRICAO_COMPLETA, P.STATUS,
          P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
          P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
        FROM dbo.vPLAN_MANUTENCAO_UGS P
        INNER JOIN OPENJSON(@plantIdsJson) TP ON CONVERT(int, TP.value) = P.UHE_ID
        WHERE P.PLANO = 'Sim'
          AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
          AND UPPER(LTRIM(RTRIM(ISNULL(P.TIPO, '')))) NOT IN ('HDF', 'HEDF')
          AND P.INICIO < @periodEnd AND P.TERMINO >= @periodStart
          AND (@unitIdsJson IS NULL OR P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIdsJson)))
        ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;

        -- 3. Aderência ao Planejamento (IDX=1 vs IDX=MAX em PLAN_MANUTENCAO_PERIODO)
        ;WITH PerStats AS (
          SELECT
            PLAN_ID,
            MIN(CASE WHEN IDX = 1 THEN INICIO END) AS baseStart,
            MIN(CASE WHEN IDX = 1 THEN TERMINO END) AS baseEnd,
            MIN(CASE WHEN IDX = 1 THEN DIAS END) AS baseDays,
            MAX(IDX) AS maxIdx,
            COUNT(*) AS revisionCount,
            SUM(CASE WHEN ESTADO_ID = 3 THEN 1 ELSE 0 END) AS rescheduledStates
          FROM dbo.PLAN_MANUTENCAO_PERIODO
          GROUP BY PLAN_ID
        )
        SELECT
          M.PLAN_ID AS planId,
          A.UHE_ID AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS plantName,
          LTRIM(RTRIM(U.SIGLA)) AS plantAcronym,
          M.ATIVO_UHE_ID AS ugId,
          LTRIM(RTRIM(A.NOME)) AS unitName,
          LTRIM(RTRIM(COALESCE(T.TIPO, 'OUTROS'))) AS type,
          LTRIM(RTRIM(COALESCE(M.DESCRICAO, ''))) AS description,
          LTRIM(RTRIM(COALESCE(E.ESTADO_NOME, ''))) AS currentStatus,
          PS.baseStart,
          PS.baseEnd,
          PS.baseDays,
          CUR.INICIO AS currentStart,
          CUR.TERMINO AS currentEnd,
          CUR.DIAS AS currentDays,
          PS.revisionCount,
          PS.rescheduledStates,
          M.RETORNO_DIARIO AS dailyReturn
        FROM PerStats PS
        INNER JOIN dbo.PLAN_MANUTENCAO_PERIODO CUR ON CUR.PLAN_ID = PS.PLAN_ID AND CUR.IDX = PS.maxIdx
        INNER JOIN dbo.PLAN_MANUTENCAO M ON M.PLAN_ID = PS.PLAN_ID
        INNER JOIN dbo.ENG_ATIVOS_UHE A ON A.ATIVO_UHE_ID = M.ATIVO_UHE_ID
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID
        INNER JOIN OPENJSON(@plantIdsJson) TP ON CONVERT(int, TP.value) = U.UP_COD
        LEFT JOIN dbo.PLAN_MANUTENCAO_TIPOS T ON T.TIPO_ID = M.TIPO_ID
        LEFT JOIN dbo.PLAN_MANUTENCAO_ESTADOS E ON E.ESTADO_ID = CUR.ESTADO_ID
        WHERE M.ATIVO = 1
          AND M.PLANO = 1
          AND UPPER(LTRIM(RTRIM(ISNULL(T.TIPO, '')))) NOT IN ('HDF', 'HEDF')
          AND CUR.INICIO < @periodEnd AND CUR.TERMINO >= @periodStart
          AND (@unitIdsJson IS NULL OR M.ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIdsJson)));

        -- 4. Plurianual para auditoria de franquias GIM/GMT/GIS
        SELECT
          P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG, P.[UG PRINCIPAL] AS ugPrincipal, P.POTENCIA,
          P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO, P.STATUS,
          P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
          P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
        FROM dbo.vPLAN_MANUTENCAO_UGS P
        INNER JOIN OPENJSON(@plantIdsJson) TP ON CONVERT(int, TP.value) = P.UHE_ID
        WHERE P.PLANO = 'Sim'
          AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
          AND UPPER(LTRIM(RTRIM(ISNULL(P.TIPO, '')))) NOT IN ('HDF', 'HEDF')
          AND UPPER(LTRIM(RTRIM(ISNULL(P.CLASSIFICACAO, '')))) IN ('GIM', 'GMT', 'GIS', 'GMP')
          AND (@unitIdsJson IS NULL OR P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIdsJson)))
        ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;
      `),
      loadSagerFranchiseConsumption({
        allowedPlantIds: targetPlantIds,
        plantId: targetPlantIds.length === 1 ? targetPlantIds[0] : null
      }).catch(() => null)
    ]);

    return {
      sagerRaw: sqlRes.recordsets[0],
      planRaw: sqlRes.recordsets[1],
      adherenceRaw: sqlRes.recordsets[2],
      franchiseRaw: sqlRes.recordsets[3],
      sagerFranquias
    };
  });

  const matchesSearch = (fields) => {
    if (!searchTerms.length) return true;
    const hay = normalizeText(fields.filter(Boolean).join(' '));
    return searchTerms.every((term) => hay.includes(term));
  };

  // 1. Classificar e filtrar registros SAGER
  const allSagerClassified = rawData.sagerRaw
    .map(classifySagerStoppage)
    .filter(Boolean)
    .filter((r) => matchesSearch([
      r.plantName, r.plantAcronym, r.unitName, r.estado, r.origem,
      r.numeroOns, r.systemName, r.equipmentName, r.rootCauseName, r.occurrence
    ]));

  // Indicador Emergência/Urgência é sempre calculado sobre o universo de desligamentos SAGER do recorte (Polo/UHE/UG/Período/Busca)
  const emergencyUrgency = computeEmergencyUrgencyStats(allSagerClassified);

  const filteredSager = allSagerClassified.filter((r) => selectedTypeSet.has(r.typeCode));

  // 2. Normalizar e filtrar intervenções do Plano
  const adherenceByPlanId = new Map();
  for (const a of rawData.adherenceRaw) {
    adherenceByPlanId.set(Number(a.planId), a);
  }

  const allPlanNormalized = rawData.planRaw
    .map((row) => {
      const ev = normalizarEventoSql(row);
      if (!ev) return null;
      const adh = adherenceByPlanId.get(Number(row.PLAN_ID));
      const baseDays = adh ? Number(adh.baseDays) : null;
      const curDays = adh ? Number(adh.currentDays) : (ev.duracao_dias != null ? Number(ev.duracao_dias) : null);
      return {
        ...ev,
        ug_id: Number(row.UG_ID),
        uhe_id: Number(row.UHE_ID),
        potencia_mw: Number(row.POTENCIA) || 0,
        base_days: baseDays,
        deviation_days: baseDays != null && curDays != null ? round(curDays - baseDays, 1) : null,
        revision_count: adh ? Number(adh.revisionCount) || 1 : 1
      };
    })
    .filter(Boolean);

  const filteredPlanEvents = allPlanNormalized.filter((ev) => {
    const t = String(ev.tipo_manut || '').toUpperCase();
    if (!selectedTypeSet.has(t)) return false;
    return matchesSearch([
      ev.usina, ev.sigla_uhe, ev.ug_str, ev.tipo_manut,
      ev.classificador, ev.estagio, ev.descricao_completa, ev.descricao_breve
    ]);
  });

  const filteredAdherenceRows = rawData.adherenceRaw.filter((r) => {
    const t = String(r.type || '').toUpperCase();
    if (!selectedTypeSet.has(t)) return false;
    return matchesSearch([r.plantName, r.plantAcronym, r.unitName, t, r.description, r.currentStatus]);
  });
  const adherence = computeAdherenceStats(filteredAdherenceRows);

  // Rateio mensal das intervenções do plano (motor ONS)
  const planMonthlyRows = agregarManutencoesMensal(filteredPlanEvents);
  const unitInfoById = new Map(targetUnits.map((u) => [u.id, u]));
  const plantInfoById = new Map(targetPlants.map((p) => [p.id, p]));

  // Map de potência por (uhe_id, ug_str) para ponderar o plano em MW·h
  const unitPowerByPlantAndName = new Map();
  for (const u of targetUnits) {
    unitPowerByPlantAndName.set(`${u.plantId}|${normalizeText(u.name)}`, u.powerMw);
  }
  const avgPlantUnitPower = new Map();
  for (const p of targetPlants) {
    const pUnits = targetUnits.filter((u) => u.plantId === p.id);
    const avg = pUnits.length ? pUnits.reduce((s, u) => s + u.powerMw, 0) / pUnits.length : 0;
    avgPlantUnitPower.set(p.id, avg);
  }

  // Estruturas mensais, por usina, por UG e matriz anual
  const monthlyMap = new Map();
  for (let y = startYear; y <= endYear; y += 1) {
    for (let m = 1; m <= 12; m += 1) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      const isFutureForSager = Boolean(catalog.lastSagerYm && ym > catalog.lastSagerYm);
      const effectiveSource = source === 'sager'
        ? 'sager'
        : source === 'planned'
          ? 'planned'
          : (isFutureForSager ? 'planned' : 'sager');
      monthlyMap.set(ym, {
        mes: ym,
        year: y,
        month: m,
        label: startYear === endYear ? MONTHS_PT[m - 1] : `${MONTHS_PT[m - 1]}/${String(y).slice(-2)}`,
        sourceTag: effectiveSource,
        dpr: 0,
        dur: 0,
        dca: 0,
        hedp: 0,
        hdfDau: 0,
        hdfDem: 0,
        hedf: 0,
        expurgo: 0,
        totalLiquid: 0,
        totalBruto: 0,
        mwhScheduled: 0,
        mwhForced: 0,
        mwhExpurgo: 0,
        plannedBaselineHours: 0
      });
    }
  }

  const byPlantMap = new Map();
  for (const p of targetPlants) {
    byPlantMap.set(p.id, {
      plantId: p.id,
      usina: p.shortName,
      acronym: p.acronym,
      complexName: p.complexName,
      sortOrder: p.sortOrder,
      powerMw: p.powerMw,
      unitCount: targetUnits.filter((u) => u.plantId === p.id).length,
      dpr: 0,
      dur: 0,
      dca: 0,
      hedp: 0,
      hdf: 0,
      hedf: 0,
      expurgo: 0,
      scheduledHours: 0,
      forcedHours: 0,
      totalLiquid: 0,
      totalBruto: 0,
      mwhScheduled: 0,
      mwhForced: 0,
      mwhExpurgo: 0,
      mwhTotal: 0,
      eventCount: 0
    });
  }

  const byUnitMap = new Map();
  for (const u of targetUnits) {
    const p = plantInfoById.get(u.plantId);
    byUnitMap.set(u.id, {
      ugId: u.id,
      unitName: u.name,
      plantId: u.plantId,
      plantName: p?.shortName || '',
      plantAcronym: p?.acronym || '',
      powerMw: u.powerMw,
      scheduledHours: 0,
      forcedHours: 0,
      durHours: 0,
      expurgo: 0,
      totalLiquid: 0,
      totalBruto: 0,
      mwhTotal: 0,
      eventCount: 0
    });
  }

  // Matriz mensal (Total / Programadas / Forçadas) por UHE+ANO e por UG+ANO
  const matrixMode = targetPlants.length === 1 || reqUnitSet.size > 0 ? 'units' : 'plants';
  const initMatrixRow = (base, totalHorasAno) => ({
    ...base,
    JAN: 0, FEV: 0, MAR: 0, ABR: 0, MAI: 0, JUN: 0,
    JUL: 0, AGO: 0, SET: 0, OUT: 0, NOV: 0, DEZ: 0,
    TotalHorasAno: totalHorasAno,
    INDISPONIBILIDADE: 0,
    DISPONIBILIDADE: 100
  });
  const matrixTotalMap = new Map();
  const matrixSchedMap = new Map();
  const matrixForcedMap = new Map();

  for (let y = startYear; y <= endYear; y += 1) {
    const yearHours = daysInYear(y) * 24;
    if (matrixMode === 'units') {
      for (const u of targetUnits) {
        const p = plantInfoById.get(u.plantId);
        const key = `${u.id}|${y}`;
        const base = { UHE_ID: u.plantId, UHE: p?.shortName || '', UG_ID: u.id, UG: u.name, ANO: y };
        matrixTotalMap.set(key, initMatrixRow(base, yearHours));
        matrixSchedMap.set(key, initMatrixRow(base, yearHours));
        matrixForcedMap.set(key, initMatrixRow(base, yearHours));
      }
    } else {
      for (const p of targetPlants) {
        const cntUnits = targetUnits.filter((u) => u.plantId === p.id).length;
        if (!cntUnits) continue;
        const key = `${p.id}|${y}`;
        const base = { UHE_ID: p.id, UHE: p.shortName, ANO: y };
        matrixTotalMap.set(key, initMatrixRow(base, yearHours * cntUnits));
        matrixSchedMap.set(key, initMatrixRow(base, yearHours * cntUnits));
        matrixForcedMap.set(key, initMatrixRow(base, yearHours * cntUnits));
      }
    }
  }

  const addMatrixHours = (plantId, ugId, year, month, schedH, forcedH) => {
    const key = matrixMode === 'units' ? `${ugId}|${year}` : `${plantId}|${year}`;
    const col = MONTHS_UPPER[month - 1];
    if (!col) return;
    const totR = matrixTotalMap.get(key);
    const schR = matrixSchedMap.get(key);
    const frcR = matrixForcedMap.get(key);
    if (totR) { totR[col] += schedH + forcedH; totR.INDISPONIBILIDADE += schedH + forcedH; }
    if (schR) { schR[col] += schedH; schR.INDISPONIBILIDADE += schedH; }
    if (frcR) { frcR[col] += forcedH; frcR.INDISPONIBILIDADE += forcedH; }
  };

  // Acumuladores de KPIs e breakdowns
  let expurgoGim = 0;
  let expurgoGis = 0;
  let expurgoGmt = 0;
  let expurgoHdce = 0;
  let scheduledEventsCount = 0;
  let forcedEventsCount = 0;

  const byStateMap = new Map([
    ['DPR', { code: 'DPR', label: 'Programada (DPR)', group: 'scheduled', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['DUR', { code: 'DUR', label: 'Urgência (DUR)', group: 'urgency', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['DAU', { code: 'DAU', label: 'Automático (DAU)', group: 'forced', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['DEM', { code: 'DEM', label: 'Emergência (DEM)', group: 'forced', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['DCA', { code: 'DCA', label: 'Nec. Agente (DCA)', group: 'scheduled', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['HEDF', { code: 'HEDF', label: 'Restr. Forçada (HEDF)', group: 'forced', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }],
    ['HEDP', { code: 'HEDP', label: 'Restr. Prog. (HEDP)', group: 'scheduled', count: 0, hours: 0, liquidHours: 0, mwh: 0, durations: [] }]
  ]);

  const simultaneityIntervals = [];

  // Sempre registra baseline planejado por mês (para linha de referência Planejado vs Realizado)
  for (const pr of planMonthlyRows) {
    const ym = String(pr.mes || '').slice(0, 7);
    const mAcc = monthlyMap.get(ym);
    if (!mAcc) continue;
    const hdp = (Number(pr.hdp_programado) || 0) + (Number(pr.hedp_programado) || 0);
    mAcc.plannedBaselineHours += hdp;
  }

  // Aplica SAGER nos meses cujo sourceTag === 'sager'
  for (const r of filteredSager) {
    const mAcc = monthlyMap.get(r.ym);
    if (!mAcc || mAcc.sourceTag !== 'sager') continue;

    const schedH = r.hdp + r.hedp;
    const forcedH = r.hdf + r.hedf;
    const mwhSched = schedH * r.powerMw;
    const mwhForced = forcedH * r.powerMw;

    if (r.estado === 'DPR') mAcc.dpr += r.hdp;
    else if (r.estado === 'DUR') mAcc.dur += r.hdp;
    else if (r.estado === 'DCA') mAcc.dca += r.hdp;
    else mAcc.dpr += r.hdp;
    mAcc.hedp += r.hedp;
    if (r.estado === 'DAU') mAcc.hdfDau += r.hdf;
    else if (r.estado === 'DEM') mAcc.hdfDem += r.hdf;
    else mAcc.hdfDau += r.hdf;
    mAcc.hedf += r.hedf;
    mAcc.expurgo += r.expurgo;
    mAcc.totalLiquid += r.liquido;
    mAcc.totalBruto += r.bruto;
    mAcc.mwhScheduled += mwhSched;
    mAcc.mwhForced += mwhForced;
    mAcc.mwhExpurgo += r.mwhExpurgo;

    if (r.expurgoHrd > 0) {
      if (r.origem === 'GIM') expurgoGim += r.expurgoHrd;
      else if (r.origem === 'GIS') expurgoGis += r.expurgoHrd;
      else if (r.origem === 'GMT') expurgoGmt += r.expurgoHrd;
      else expurgoGis += r.expurgoHrd;
    }
    expurgoHdce += r.expurgoHdce;

    const pAcc = byPlantMap.get(r.plantId);
    if (pAcc) {
      if (r.estado === 'DUR') pAcc.dur += r.hdp;
      else if (r.estado === 'DCA') pAcc.dca += r.hdp;
      else pAcc.dpr += r.hdp;
      pAcc.hedp += r.hedp;
      pAcc.hdf += r.hdf;
      pAcc.hedf += r.hedf;
      pAcc.expurgo += r.expurgo;
      pAcc.scheduledHours += schedH;
      pAcc.forcedHours += forcedH;
      pAcc.totalLiquid += r.liquido;
      pAcc.totalBruto += r.bruto;
      pAcc.mwhScheduled += mwhSched;
      pAcc.mwhForced += mwhForced;
      pAcc.mwhExpurgo += r.mwhExpurgo;
      pAcc.mwhTotal += mwhSched + mwhForced;
    }

    const uAcc = byUnitMap.get(r.ugId);
    if (uAcc) {
      uAcc.scheduledHours += schedH;
      uAcc.forcedHours += forcedH;
      if (r.estado === 'DUR') uAcc.durHours += r.hdp;
      uAcc.expurgo += r.expurgo;
      uAcc.totalLiquid += r.liquido;
      uAcc.totalBruto += r.bruto;
      uAcc.mwhTotal += mwhSched + mwhForced;
    }

    addMatrixHours(r.plantId, r.ugId, r.year, r.month, schedH, forcedH);

    if (r.isShutdown && Number.isFinite(r.startMs) && Number.isFinite(r.endMs) && r.endMs > r.startMs) {
      simultaneityIntervals.push({
        startMs: r.startMs,
        endMs: r.endMs,
        ugId: r.ugId,
        powerMw: r.powerMw
      });
    }
  }

  // Contagens por estado SAGER (usando eventos deduplicados para desligamentos + rows para restrições)
  const usedSagerYms = new Set([...monthlyMap.values()].filter((m) => m.sourceTag === 'sager').map((m) => m.mes));
  for (const ev of emergencyUrgency.distinctEvents) {
    if (!selectedTypeSet.has(ev.typeCode) || !usedSagerYms.has(ev.ym)) continue;
    const st = byStateMap.get(ev.estado);
    if (st) {
      st.count += 1;
      st.hours += ev.durationHours;
      st.liquidHours += ev.liquido;
      st.mwh += ev.mwhLiquid;
      st.durations.push(ev.durationHours);
    }
    if (ev.estado === 'DAU' || ev.estado === 'DEM') forcedEventsCount += 1;
    else scheduledEventsCount += 1;
    const pAcc = byPlantMap.get(ev.plantId);
    if (pAcc) pAcc.eventCount += 1;
    const uAcc = byUnitMap.get(ev.ugId);
    if (uAcc) uAcc.eventCount += 1;
  }
  for (const r of filteredSager) {
    if (r.isShutdown || !usedSagerYms.has(r.ym)) continue;
    const st = byStateMap.get(r.typeCode);
    if (st) {
      st.count += 1;
      st.hours += r.liquido;
      st.liquidHours += r.liquido;
      st.mwh += r.mwhLiquid;
      st.durations.push(r.liquido);
    }
    if (r.typeCode === 'HEDF') forcedEventsCount += 1;
    else scheduledEventsCount += 1;
  }

  // Aplica Planejamento nos meses cujo sourceTag === 'planned'
  const usedPlannedYms = new Set([...monthlyMap.values()].filter((m) => m.sourceTag === 'planned').map((m) => m.mes));
  if (usedPlannedYms.size > 0) {
    for (const pr of planMonthlyRows) {
      const ym = String(pr.mes || '').slice(0, 7);
      if (!usedPlannedYms.has(ym)) continue;
      const mAcc = monthlyMap.get(ym);
      if (!mAcc) continue;

      const hdp = (Number(pr.hdp_programado) || 0) + (Number(pr.hedp_programado) || 0);
      const exp = Number(pr.horas_expurgadas) || 0;
      const bruto = hdp + exp;
      const pId = Number(pr.uhe_id);
      const ugPower = unitPowerByPlantAndName.get(`${pId}|${normalizeText(pr.ug_str)}`) || avgPlantUnitPower.get(pId) || 0;
      const mwhSched = hdp * ugPower;
      const mwhExp = exp * ugPower;

      mAcc.dpr += hdp;
      mAcc.expurgo += exp;
      mAcc.totalLiquid += hdp;
      mAcc.totalBruto += bruto;
      mAcc.mwhScheduled += mwhSched;
      mAcc.mwhExpurgo += mwhExp;

      const cls = String(pr.classificador_dominante || '').toUpperCase();
      if (cls === 'GIM') expurgoGim += exp;
      else if (cls === 'GMT') expurgoGmt += exp;
      else if (cls === 'GRB') expurgoHdce += exp;
      else expurgoGis += exp;

      const pAcc = byPlantMap.get(pId);
      if (pAcc) {
        pAcc.dpr += hdp;
        pAcc.scheduledHours += hdp;
        pAcc.expurgo += exp;
        pAcc.totalLiquid += hdp;
        pAcc.totalBruto += bruto;
        pAcc.mwhScheduled += mwhSched;
        pAcc.mwhExpurgo += mwhExp;
        pAcc.mwhTotal += mwhSched;
      }

      // Localiza UG para matriz e byUnit
      const matchedUnit = targetUnits.find(
        (u) => u.plantId === pId && normalizeText(u.name) === normalizeText(pr.ug_str)
      );
      if (matchedUnit) {
        const uAcc = byUnitMap.get(matchedUnit.id);
        if (uAcc) {
          uAcc.scheduledHours += hdp;
          uAcc.expurgo += exp;
          uAcc.totalLiquid += hdp;
          uAcc.totalBruto += bruto;
          uAcc.mwhTotal += mwhSched;
        }
      }
      addMatrixHours(pId, matchedUnit?.id || 0, mAcc.year, mAcc.month, hdp, 0);
    }

    for (const ev of filteredPlanEvents) {
      if (!ev.ativa_no_plano) continue;
      const sMs = ev.data_inicio ? Date.parse(`${String(ev.data_inicio).slice(0, 10)}T00:00:00Z`) : NaN;
      const eMs = ev.data_fim ? Date.parse(`${String(ev.data_fim).slice(0, 10)}T23:59:59Z`) : NaN;
      const ymStart = String(ev.data_inicio || '').slice(0, 7);
      const ymEnd = String(ev.data_fim || '').slice(0, 7);
      if (!usedPlannedYms.has(ymStart) && !usedPlannedYms.has(ymEnd)) continue;
      scheduledEventsCount += 1;
      const pAcc = byPlantMap.get(ev.uhe_id);
      if (pAcc) pAcc.eventCount += 1;
      const uAcc = byUnitMap.get(ev.ug_id);
      if (uAcc) uAcc.eventCount += 1;
      const st = byStateMap.get('DPR');
      if (st) {
        st.count += 1;
        st.hours += Number(ev.horas_brutas) || 0;
        st.liquidHours += Number(ev.indisponibilidade_horas) || 0;
        st.mwh += (Number(ev.indisponibilidade_horas) || 0) * (ev.potencia_mw || 0);
        st.durations.push(Number(ev.horas_brutas) || 0);
      }
      if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
        simultaneityIntervals.push({
          startMs: Math.max(sMs, periodStart.getTime()),
          endMs: Math.min(eMs, periodEnd.getTime()),
          ugId: ev.ug_id,
          powerMw: ev.potencia_mw || (unitInfoById.get(ev.ug_id)?.powerMw || 0)
        });
      }
    }
  }

  // Simultaneidade
  const simultaneity = computeSimultaneity(simultaneityIntervals);

  // Horas de período (HP) totais e ponderadas pela potência das UGs selecionadas
  let totalPeriodHours = 0;
  let totalPeriodMwh = 0;
  for (let y = startYear; y <= endYear; y += 1) {
    const yh = daysInYear(y) * 24;
    for (const u of targetUnits) {
      totalPeriodHours += yh;
      totalPeriodMwh += yh * (u.powerMw || 0);
    }
  }

  // Finalizar monthlySeries
  const monthlySeries = [...monthlyMap.values()].map((m) => {
    const eu = emergencyUrgency.monthlyMap.get(m.mes);
    const sim = simultaneity.byMonth.get(m.mes);
    return {
      ...m,
      dpr: round(m.dpr, 2),
      dur: round(m.dur, 2),
      dca: round(m.dca, 2),
      hedp: round(m.hedp, 2),
      hdfDau: round(m.hdfDau, 2),
      hdfDem: round(m.hdfDem, 2),
      hedf: round(m.hedf, 2),
      expurgo: round(m.expurgo, 2),
      totalLiquid: round(m.totalLiquid, 2),
      totalBruto: round(m.totalBruto, 2),
      mwhScheduled: round(m.mwhScheduled, 1),
      mwhForced: round(m.mwhForced, 1),
      mwhExpurgo: round(m.mwhExpurgo, 1),
      plannedBaselineHours: round(m.plannedBaselineHours, 2),
      emUrgDurationPct: eu ? pct(eu.emUrgHours, eu.totalHours, 1) : null,
      emUrgCountPct: eu ? pct(eu.emUrgCount, eu.totalCount, 1) : null,
      peakUnits: sim?.peakUnits || 0,
      peakMw: sim?.peakMw || 0
    };
  });

  // Totais KPI
  const dprHours = round(monthlySeries.reduce((s, m) => s + m.dpr, 0), 2);
  const durHours = round(monthlySeries.reduce((s, m) => s + m.dur, 0), 2);
  const dcaHours = round(monthlySeries.reduce((s, m) => s + m.dca, 0), 2);
  const hedpHours = round(monthlySeries.reduce((s, m) => s + m.hedp, 0), 2);
  const scheduledHours = round(dprHours + durHours + dcaHours + hedpHours, 2);
  const dauHours = round(monthlySeries.reduce((s, m) => s + m.hdfDau, 0), 2);
  const demHours = round(monthlySeries.reduce((s, m) => s + m.hdfDem, 0), 2);
  const hdfHours = round(dauHours + demHours, 2);
  const hedfHours = round(monthlySeries.reduce((s, m) => s + m.hedf, 0), 2);
  const forcedHours = round(hdfHours + hedfHours, 2);
  const totalUnavailableHours = round(scheduledHours + forcedHours, 2);
  const expurgoHours = round(monthlySeries.reduce((s, m) => s + m.expurgo, 0), 2);
  const totalBrutoHours = round(totalUnavailableHours + expurgoHours, 2);

  const scheduledMwh = round(monthlySeries.reduce((s, m) => s + m.mwhScheduled, 0), 1);
  const forcedMwh = round(monthlySeries.reduce((s, m) => s + m.mwhForced, 0), 1);
  const expurgoMwh = round(monthlySeries.reduce((s, m) => s + m.mwhExpurgo, 0), 1);
  const totalMwh = round(scheduledMwh + forcedMwh, 1);

  const availabilityPct = totalPeriodHours > 0
    ? round((1 - totalUnavailableHours / totalPeriodHours) * 100, 2)
    : null;
  const weightedUnavailPct = totalPeriodMwh > 0
    ? round((totalMwh / totalPeriodMwh) * 100, 2)
    : null;

  // Finalizar byPlant
  const periodYearsHours = Array.from({ length: endYear - startYear + 1 }, (_, i) => daysInYear(startYear + i) * 24)
    .reduce((s, h) => s + h, 0);

  const byPlant = [...byPlantMap.values()]
    .map((p) => {
      const hp = periodYearsHours * Math.max(1, p.unitCount);
      const eu = emergencyUrgency.byPlantMap.get(p.plantId);
      return {
        ...p,
        dpr: round(p.dpr, 2),
        dur: round(p.dur, 2),
        dca: round(p.dca, 2),
        hedp: round(p.hedp, 2),
        hdf: round(p.hdf, 2),
        hedf: round(p.hedf, 2),
        expurgo: round(p.expurgo, 2),
        scheduledHours: round(p.scheduledHours, 2),
        forcedHours: round(p.forcedHours, 2),
        totalLiquid: round(p.totalLiquid, 2),
        totalBruto: round(p.totalBruto, 2),
        mwhScheduled: round(p.mwhScheduled, 1),
        mwhForced: round(p.mwhForced, 1),
        mwhExpurgo: round(p.mwhExpurgo, 1),
        mwhTotal: round(p.mwhTotal, 1),
        availabilityPct: hp > 0 ? round((1 - p.totalLiquid / hp) * 100, 2) : null,
        unavailabilityPct: hp > 0 ? round((p.totalLiquid / hp) * 100, 2) : null,
        emUrgDurationPct: eu ? pct(eu.emUrgHours, eu.totalHours, 1) : null,
        emUrgCountPct: eu ? pct(eu.emUrgCount, eu.totalCount, 1) : null
      };
    })
    .filter((p) => p.totalBruto > 0 || p.unitCount > 0)
    .sort((a, b) => b.totalLiquid - a.totalLiquid || b.totalBruto - a.totalBruto);

  const byUnit = [...byUnitMap.values()]
    .map((u) => ({
      ...u,
      scheduledHours: round(u.scheduledHours, 2),
      forcedHours: round(u.forcedHours, 2),
      durHours: round(u.durHours, 2),
      expurgo: round(u.expurgo, 2),
      totalLiquid: round(u.totalLiquid, 2),
      totalBruto: round(u.totalBruto, 2),
      mwhTotal: round(u.mwhTotal, 1),
      availabilityPct: periodYearsHours > 0 ? round((1 - u.totalLiquid / periodYearsHours) * 100, 2) : null
    }))
    .sort((a, b) => b.totalLiquid - a.totalLiquid || a.unitName.localeCompare(b.unitName));

  const byState = [...byStateMap.values()]
    .map((s) => ({
      code: s.code,
      label: s.label,
      group: s.group,
      count: s.count,
      hours: round(s.hours, 2),
      liquidHours: round(s.liquidHours, 2),
      mwh: round(s.mwh, 1),
      avgHours: s.count > 0 ? round(s.hours / s.count, 2) : null,
      medianHours: median(s.durations)
    }))
    .filter((s) => s.count > 0 || s.hours > 0);

  // Finalizar matrizes mensais
  const finalizeMatrix = (map) => [...map.values()].map((row) => {
    const out = { ...row };
    for (const m of MONTHS_UPPER) out[m] = round(out[m], 2);
    out.INDISPONIBILIDADE = round(out.INDISPONIBILIDADE, 2);
    out.DISPONIBILIDADE = out.TotalHorasAno > 0
      ? round((1 - out.INDISPONIBILIDADE / out.TotalHorasAno) * 100, 2)
      : 100;
    return out;
  });

  // Catálogo unificado (Programadas + Forçadas/SAGER)
  const forcedCatalog = emergencyUrgency.distinctEvents
    .filter((ev) => selectedTypeSet.has(ev.typeCode))
    .concat(filteredSager.filter((r) => !r.isShutdown))
    .sort((a, b) => (b.startMs || 0) - (a.startMs || 0))
    .slice(0, 400)
    .map((ev) => ({
      ugId: ev.ugId,
      plantId: ev.plantId,
      usina: ev.plantName,
      sigla: ev.plantAcronym,
      ug: ev.unitName,
      estado: ev.typeCode,
      origem: ev.origem || '—',
      numeroOns: ev.numeroOns || '—',
      inicio: toIsoDateTime(ev.inicio),
      termino: toIsoDateTime(ev.termino),
      duracaoHoras: round(ev.durationHours, 2),
      liquidoHoras: round(ev.liquido, 2),
      expurgoHoras: round(ev.expurgo, 2),
      mwh: round(ev.mwhLiquid, 1),
      sistema: ev.systemName || '—',
      causaRaiz: ev.rootCauseName || '—',
      ocorrencia: ev.occurrence || '—',
      validado: ev.validated,
      contabilizadoCtg: ev.countedCtg,
      forcedId: ev.forcedId
    }));

  // Auditoria de franquias GIM/GMT/GIS
  const eventosFranquia = rawData.franchiseRaw
    .map((row) => normalizarEventoSql(row))
    .filter(Boolean);
  const auditoriaFranquias = calcularAuditoriaFranquias(eventosFranquia, rawData.sagerFranquias);

  return {
    filters: filtersResponse,
    kpis: {
      totalUnavailableHours,
      totalBrutoHours,
      totalPeriodHours,
      availabilityPct,
      weightedUnavailPct,
      scheduledHours,
      dprHours,
      durHours,
      dcaHours,
      hedpHours,
      scheduledEvents: scheduledEventsCount,
      durShareOfHdpPct: pct(durHours, dprHours + durHours + dcaHours, 1),
      forcedHours,
      hdfHours,
      dauHours,
      demHours,
      hedfHours,
      forcedEvents: forcedEventsCount,
      forcedSharePct: pct(forcedHours, totalUnavailableHours, 1),
      expurgoHours,
      taxaExpurgoPct: pct(expurgoHours, totalBrutoHours, 1),
      expurgoGim: round(expurgoGim, 2),
      expurgoGis: round(expurgoGis, 2),
      expurgoGmt: round(expurgoGmt, 2),
      expurgoHdce: round(expurgoHdce, 2),
      adherence: adherence.summary,
      weightedImpact: {
        totalMwh,
        scheduledMwh,
        forcedMwh,
        expurgoMwh,
        peakSimultaneousUnits: simultaneity.peakSimultaneousUnits,
        peakSimultaneousMw: simultaneity.peakSimultaneousMw,
        peakTimestamp: simultaneity.peakTimestamp
      },
      emergencyUrgency: {
        durationPct: emergencyUrgency.durationPct,
        countPct: emergencyUrgency.countPct,
        emergencyUrgencyHours: emergencyUrgency.emergencyUrgencyHours,
        totalShutdownHours: emergencyUrgency.totalShutdownHours,
        emergencyUrgencyCount: emergencyUrgency.emergencyUrgencyCount,
        totalShutdownCount: emergencyUrgency.totalShutdownCount,
        breakdown: emergencyUrgency.breakdown
      }
    },
    monthlySeries,
    byPlant,
    byUnit,
    byState,
    adherenceByType: adherence.byType,
    adherenceByPlant: adherence.byPlant,
    matrix: {
      mode: matrixMode,
      rowsTotal: finalizeMatrix(matrixTotalMap),
      rowsScheduled: finalizeMatrix(matrixSchedMap),
      rowsForced: finalizeMatrix(matrixForcedMap)
    },
    catalog: {
      scheduled: filteredPlanEvents.slice(0, 400),
      scheduledTotal: filteredPlanEvents.length,
      forced: forcedCatalog,
      forcedTotal: emergencyUrgency.distinctEvents.filter((ev) => selectedTypeSet.has(ev.typeCode)).length
        + filteredSager.filter((r) => !r.isShutdown).length
    },
    auditoriaFranquias
  };
}

function buildEmptyResponse(filters) {
  return {
    filters,
    kpis: {
      totalUnavailableHours: 0,
      totalBrutoHours: 0,
      totalPeriodHours: 0,
      availabilityPct: null,
      weightedUnavailPct: null,
      scheduledHours: 0,
      dprHours: 0,
      durHours: 0,
      dcaHours: 0,
      hedpHours: 0,
      scheduledEvents: 0,
      durShareOfHdpPct: null,
      forcedHours: 0,
      hdfHours: 0,
      dauHours: 0,
      demHours: 0,
      hedfHours: 0,
      forcedEvents: 0,
      forcedSharePct: null,
      expurgoHours: 0,
      taxaExpurgoPct: null,
      expurgoGim: 0,
      expurgoGis: 0,
      expurgoGmt: 0,
      expurgoHdce: 0,
      adherence: computeAdherenceStats([]).summary,
      weightedImpact: {
        totalMwh: 0,
        scheduledMwh: 0,
        forcedMwh: 0,
        expurgoMwh: 0,
        peakSimultaneousUnits: 0,
        peakSimultaneousMw: 0,
        peakTimestamp: null
      },
      emergencyUrgency: {
        durationPct: null,
        countPct: null,
        emergencyUrgencyHours: 0,
        totalShutdownHours: 0,
        emergencyUrgencyCount: 0,
        totalShutdownCount: 0,
        breakdown: []
      }
    },
    monthlySeries: [],
    byPlant: [],
    byUnit: [],
    byState: [],
    adherenceByType: [],
    adherenceByPlant: [],
    matrix: { mode: 'plants', rowsTotal: [], rowsScheduled: [], rowsForced: [] },
    catalog: { scheduled: [], scheduledTotal: 0, forced: [], forcedTotal: 0 },
    auditoriaFranquias: []
  };
}

module.exports = {
  getStoppageAnalysis,
  classifySagerStoppage,
  computeEmergencyUrgencyStats,
  computeSimultaneity,
  computeAdherenceStats
};
