const { getPool, sql } = require('../config/database');
const { getOnsDataset } = require('../services/onsSyncService');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { getFinancialSnapshot } = require('./fidFinancialRepository');
const { getForcedOutageForm } = require('./forcedOutageEditRepository');
const { suggestFailureClassification } = require('../services/failureSuggestionService');
const { executiveCache } = require('../services/readCache');

let finEngineCache = null;
async function getFinEngine() {
  if (finEngineCache) return finEngineCache;
  try {
    const loaded = require('../../public/js/fid-financial-engine.mjs');
    if (loaded && typeof loaded.calculateAjiIndexDeltaImpact === 'function') {
      finEngineCache = loaded;
      return finEngineCache;
    }
  } catch {
    // Fallback para ambientes sem require(esm)
  }
  finEngineCache = await import('../../public/js/fid-financial-engine.mjs');
  return finEngineCache;
}

const UNCLASSIFIED_LABEL = 'Não classificado';
const PLACEHOLDER_LABELS = new Set([
  '',
  'informacao nao disponivel',
  'informação não disponível',
  'nao informado',
  'não informado',
  'nao informada',
  'não informada',
  'n/a',
  '-'
]);

const ORIGIN_LABELS = Object.freeze({
  GUM: 'GUM · Responsabilidade da Usina',
  GMT: 'GMT · Mexilhão Dourado / Plantas Aquáticas',
  GIS: 'GIS · Determinação ONS/ANEEL ou Aproveitamento',
  GIM: 'GIM · Modernização / Reforma',
  GRB: 'GRB · Rede Básica / Transmissão',
  GAC: 'GAC · Ativo de Conexão',
  GRE: 'GRE · Restrição de Queda Útil',
  GIC: 'GIC · Início de Operação Comercial',
  GHN: 'GHN · Restrição Ambiental / Navegação'
});

const VALID_SCOPES = new Set(['all_forced', 'ctg', 'intempestivas', 'gum']);

function normalizeText(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPlaceholder(value) {
  const clean = normalizeText(value).toLowerCase();
  return PLACEHOLDER_LABELS.has(clean);
}

function cleanClassification(value) {
  const clean = normalizeText(value);
  return isPlaceholder(clean) ? null : clean;
}

function parseOptionalInt(value, label) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) {
    throw Object.assign(new Error(`Filtro ${label} inválido.`), { statusCode: 400 });
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) {
    throw Object.assign(new Error(`Filtro ${label} inválido.`), { statusCode: 400 });
  }
  return n;
}

function getSaoPauloNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    year: Number(byType.year),
    month: Number(byType.month),
    day: Number(byType.day)
  };
}

function resolvePeriodRange(periodRaw) {
  const now = getSaoPauloNow();
  const period = String(periodRaw || '60m').trim().toLowerCase();
  const tomorrowUtc = new Date(Date.UTC(now.year, now.month - 1, now.day + 1));

  if (period === 'all') {
    return {
      period: 'all',
      label: `Histórico Completo (2016–${now.year})`,
      startDate: new Date(Date.UTC(2016, 0, 1)),
      endDate: tomorrowUtc,
      goalYear: now.year,
      granularity: 'quarter'
    };
  }

  if (period === '12m') {
    const start = new Date(Date.UTC(now.year, now.month - 12, 1));
    return {
      period: '12m',
      label: 'Últimos 12 meses',
      startDate: start,
      endDate: tomorrowUtc,
      goalYear: now.year,
      granularity: 'month'
    };
  }

  if (period === '60m') {
    const start = new Date(Date.UTC(now.year, now.month - 60, 1));
    return {
      period: '60m',
      label: 'Últimos 60 meses (Janela ONS)',
      startDate: start,
      endDate: tomorrowUtc,
      goalYear: now.year,
      granularity: 'month'
    };
  }

  if (period === 'current-year' || /^\d{4}$/.test(period)) {
    const year = period === 'current-year' ? now.year : Number(period);
    if (year < 2016 || year > now.year) {
      throw Object.assign(new Error(`Ano fora da faixa disponível (2016–${now.year}).`), { statusCode: 400 });
    }
    const end = year === now.year ? tomorrowUtc : new Date(Date.UTC(year + 1, 0, 1));
    return {
      period,
      label: year === now.year ? `${year} (Ano Atual YTD)` : `Ano ${year}`,
      startDate: new Date(Date.UTC(year, 0, 1)),
      endDate: end,
      goalYear: year,
      granularity: 'month'
    };
  }

  throw Object.assign(new Error('Período inválido. Use 60m, 12m, all, current-year ou um ano (2016–atual).'), { statusCode: 400 });
}

function parseFilters(raw = {}) {
  const periodInfo = resolvePeriodRange(raw.period);
  const scope = String(raw.scope || 'intempestivas').trim().toLowerCase();
  if (!VALID_SCOPES.has(scope)) {
    throw Object.assign(new Error('Escopo inválido. Use all_forced, ctg, intempestivas ou gum.'), { statusCode: 400 });
  }
  const forBank = raw.forBank === true;
  const defaultCtg = forBank && scope !== 'ctg' ? 'all' : '1';
  const ctg = String(raw.countedCTG ?? '').trim() || defaultCtg;
  if (!['0', '1', 'all'].includes(ctg)) {
    throw Object.assign(new Error('Filtro CTG inválido. Use 0, 1 ou all.'), { statusCode: 400 });
  }
  const complex = normalizeText(raw.complex) || null;
  if (complex && complex.length > 100) {
    throw Object.assign(new Error('Filtro de complexo inválido.'), { statusCode: 400 });
  }
  const plantId = parseOptionalInt(raw.plant, 'UHE');
  const unitId = parseOptionalInt(raw.unit, 'UG');
  const system = normalizeText(raw.system).slice(0, 150) || null;

  return {
    ...periodInfo,
    scope,
    countedCTG: ctg === 'all' ? null : Number(ctg),
    forBank,
    complex,
    plantId,
    unitId,
    system
  };
}

function computeAvailabilityImpact(started, durationHours, powerMw, plant) {
  if (!plant) return null;
  const year = started.getUTCFullYear();
  const month = started.getUTCMonth();
  const referenceHours = (Date.UTC(year, month, 1) - Date.UTC(year - 5, month, 1)) / 3600000;
  const usePower = plant.unitPowerSum > 0 && powerMw > 0;
  const weight = usePower ? powerMw / plant.unitPowerSum : plant.nrUgsOns > 0 ? 1 / plant.nrUgsOns : null;
  return weight === null ? null : round(100 * durationHours * weight / referenceHours, 8);
}

function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const idx = (sortedAsc.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

function formatYearMonth(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function formatShortMonthLabel(year, month) {
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  return `${months[month - 1] || month}/${String(year).slice(-2)}`;
}

function formatQuarterKey(year, month) {
  const q = Math.ceil(month / 3);
  return `${year}-T${q}`;
}

function formatQuarterLabel(year, month) {
  const q = Math.ceil(month / 3);
  return `${q}T/${String(year).slice(-2)}`;
}

/** Carrega referências oficiais ONS (TEIFa 60m por UHE e média das 5 faixas SIN) do snapshot local. */
async function loadOnsBenchmarks() {
  try {
    const ons = await getOnsDataset();
    if (!ons) return { mesBase: null, bandsByFaixa: new Map(), latestByCeg: new Map() };
    const bandsByFaixa = new Map();
    for (const f of ons.projecao_faixas || []) {
      bandsByFaixa.set(Number(f.faixa), {
        faixa: Number(f.faixa),
        label: f.faixa_label,
        teifaSinPct: f.teifa_proj_pct != null ? Number(f.teifa_proj_pct) : null,
        teifRef2022Pct: f.teif_ref_2022_pct != null ? Number(f.teif_ref_2022_pct) : null,
        idProj2028Pct: f.id_proj_2028_pct != null ? Number(f.id_proj_2028_pct) : null
      });
    }
    const latestByCeg = new Map();
    for (const row of ons.acumulado || []) {
      if (!row.cod_ceg || row.teifa_pct == null) continue;
      const prev = latestByCeg.get(row.cod_ceg);
      if (!prev || String(row.mes_fim_historico) > String(prev.mes_fim_historico)) {
        latestByCeg.set(row.cod_ceg, row);
      }
    }
    return {
      mesBase: ons.mes_base || null,
      generatedUtc: ons.gerado_utc || null,
      bandsByFaixa,
      latestByCeg
    };
  } catch {
    return { mesBase: null, generatedUtc: null, bandsByFaixa: new Map(), latestByCeg: new Map() };
  }
}

/** Consulta completa de análise de falhas e confiabilidade das unidades geradoras. */
async function getFailureAnalysisData(rawFilters = {}) {
  const filters = parseFilters(rawFilters);
  filters.allowedPlantIds = rawFilters.allowedPlantIds ?? null;
  const cacheKey = `failure-analysis:${JSON.stringify({
    period: filters.period,
    scope: filters.scope,
    countedCTG: filters.countedCTG,
    complex: filters.complex,
    plantId: filters.plantId,
    unitId: filters.unitId,
    system: filters.system,
    allowedPlantIds: filters.allowedPlantIds,
    forBank: filters.forBank
  })}`;

  return executiveCache.get(cacheKey, () => computeFailureAnalysis(filters));
}

async function computeFailureAnalysis(filters) {
  const pool = await getPool();
  const [onsBench, financialSnapshot, finEngine, sqlResult] = await Promise.all([
    loadOnsBenchmarks(),
    getFinancialSnapshot({ pool }).catch(() => ({ aji_ciclos: [] })),
    getFinEngine(),
    queryFailureDatabase(pool, filters)
  ]);
  const ajiCycles = financialSnapshot?.aji_ciclos || [];

  const plantsRaw = sqlResult.recordsets[0] || [];
  const unitsRaw = sqlResult.recordsets[1] || [];
  const sagerMonthlyRaw = sqlResult.recordsets[2] || [];
  const eventsRaw = sqlResult.recordsets[3] || [];
  const goalsRaw = sqlResult.recordsets[4] || [];
  const sapNotesRaw = sqlResult.recordsets[5] || [];
  const risksRaw = sqlResult.recordsets[6] || [];
  const predAnormRaw = sqlResult.recordsets[7] || [];
  const systemsCatalogRaw = sqlResult.recordsets[8] || [];

  const allowedPlants = filters.allowedPlantIds && new Set(filters.allowedPlantIds);

  // Mapas de apoio de usinas e unidades
  const plantsById = new Map();
  for (const p of plantsRaw) {
    const id = Number(p.plantId);
    if (allowedPlants && !allowedPlants.has(id)) continue;
    const metaOns = resolveCtgOnsMeta({
      sigla: p.acronym,
      shortName: p.shortName,
      name: p.name,
      onsName: p.onsName
    });
    const band = metaOns ? onsBench.bandsByFaixa.get(metaOns.faixa) : null;
    const onsLatest = metaOns ? onsBench.latestByCeg.get(metaOns.cod_ceg) : null;
    const codCeg = metaOns?.cod_ceg || null;
    const ajiEligible = finEngine.isAjiEligible({ cod_ceg: codCeg });
    const ajiUpdatedCycle = ajiEligible ? finEngine.getUpdatedAjiCycle(ajiCycles, codCeg) : null;
    plantsById.set(id, {
      id,
      order: Number(p.plantOrder) || 999,
      acronym: normalizeText(p.acronym),
      prefix: normalizeText(p.prefix) || 'UHE',
      name: normalizeText(p.name),
      shortName: normalizeText(p.shortName) || normalizeText(p.name),
      complex: normalizeText(p.complexName),
      powerMw: Number(p.powerMw) || 0,
      nrUgs: Number(p.nrUgs) || 0,
      nrUgsOns: Number(p.nrUgsOns) || 0,
      turbine: normalizeText(p.turbine) || '—',
      physicalGuarantee: p.physicalGuarantee != null ? Number(p.physicalGuarantee) : null,
      startYear: p.startYear != null ? Number(p.startYear) : null,
      codCeg,
      ajiEligible,
      ajiGagUpdatedBrl: ajiUpdatedCycle?.gag_brl_ano ?? null,
      ajiGagCycleLabel: ajiUpdatedCycle?.ciclo_label ?? null,
      sinFaixa: metaOns?.faixa || null,
      sinBandLabel: band?.label || null,
      sinBandTeifaPct: band?.teifaSinPct ?? null,
      sinBandTeifRef2022Pct: band?.teifRef2022Pct ?? null,
      teifa60mOnsPct: onsLatest?.teifa_pct != null ? Number(onsLatest.teifa_pct) : null,
      id60mOnsPct: onsLatest?.id_verificado_pct != null ? Number(onsLatest.id_verificado_pct) : null,
      unitPowerSum: 0,
      units: []
    });
  }

  const unitsById = new Map();
  for (const u of unitsRaw) {
    const unitId = Number(u.unitId);
    const plantId = Number(u.plantId);
    const plant = plantsById.get(plantId);
    if (!plant) continue;
    const item = {
      id: unitId,
      plantId,
      plantShortName: plant.shortName,
      plantAcronym: plant.acronym,
      complex: plant.complex,
      turbine: plant.turbine,
      name: normalizeText(u.unitName),
      powerMw: Number(u.powerMw) || 0,
      modernized: Boolean(u.modernized),
      chtAtual: u.chtAtual != null && Number(u.chtAtual) > 0 ? Number(u.chtAtual) : null
    };
    unitsById.set(unitId, item);
    plant.units.push(item);
    plant.unitPowerSum += item.powerMw;
  }

  // Metas CTG por UHE
  const goalByPlantId = new Map();
  for (const g of goalsRaw) {
    goalByPlantId.set(Number(g.plantId), {
      goal80: g.goal80 != null ? Number(g.goal80) : null,
      goal100: g.goal100 != null ? Number(g.goal100) : null,
      goal120: g.goal120 != null ? Number(g.goal120) : null
    });
  }

  // Riscos abertos por UHE
  const openRisksByPlantId = new Map();
  const risksBySystem = new Map();
  let totalOpenRisks = 0;
  let totalCriticalOpenRisks = 0;
  for (const r of risksRaw) {
    const pid = Number(r.plantId);
    const qty = Number(r.openCount) || 0;
    const crit = Number(r.criticalCount) || 0;
    openRisksByPlantId.set(pid, (openRisksByPlantId.get(pid) || 0) + qty);
    totalOpenRisks += qty;
    totalCriticalOpenRisks += crit;
    const sys = normalizeText(r.riskSystem) || 'Outros';
    risksBySystem.set(sys, (risksBySystem.get(sys) || 0) + qty);
  }

  // Notas SAP H1/H2 por UHE
  const sapByPlantId = new Map();
  let totalSapH1 = 0;
  let totalSapH2 = 0;
  for (const s of sapNotesRaw) {
    const pid = Number(s.plantId);
    const h1 = Number(s.h1Defects) || 0;
    const h2 = Number(s.h2Failures) || 0;
    sapByPlantId.set(pid, { h1, h2 });
    totalSapH1 += h1;
    totalSapH2 += h2;
  }

  // Anormalidades preditivas no período
  let totalPredAnorm = 0;
  for (const a of predAnormRaw) {
    totalPredAnorm += Number(a.anormCount) || 0;
  }

  // Agregação das horas SAGER (HS, HP, HDF, HEDF, HDP, HEDP, HRD, HDCE)
  const totalsHours = {
    hs: 0, hp: 0, hdf: 0, hedf: 0, hdp: 0, hedp: 0, hrd: 0, hdce: 0,
    teifaNum: 0, teifaDen: 0, teipNum: 0, teipDen: 0
  };
  const hoursByPlant = new Map();
  const hoursByUnit = new Map();
  const hoursByBucket = new Map();
  const hoursByModGroup = {
    modernized: { hs: 0, hp: 0, hdfHedf: 0, teifaNum: 0, teifaDen: 0, unitIds: new Set() },
    nonModernized: { hs: 0, hp: 0, hdfHedf: 0, teifaNum: 0, teifaDen: 0, unitIds: new Set() }
  };

  function addHourAcc(target, row, power) {
    const hs = Number(row.hs) || 0;
    const hp = Number(row.hp) || 0;
    const hdf = Number(row.hdf) || 0;
    const hedf = Number(row.hedf) || 0;
    const hdp = Number(row.hdp) || 0;
    const hedp = Number(row.hedp) || 0;
    const hrd = Number(row.hrd) || 0;
    const hdce = Number(row.hdce) || 0;
    const w = power > 0 ? power : 1;
    target.hs += hs;
    target.hp += hp;
    target.hdf += hdf;
    target.hedf += hedf;
    target.hdp += hdp;
    target.hedp += hedp;
    target.hrd += hrd;
    target.hdce += hdce;
    target.teifaNum += w * (hdf + hedf);
    target.teifaDen += w * (hdf + hedf + hs + hdce + hrd);
    target.teipNum += w * (hdp + hedp);
    target.teipDen += w * hp;
  }

  const createHourAcc = () => ({
    hs: 0, hp: 0, hdf: 0, hedf: 0, hdp: 0, hedp: 0, hrd: 0, hdce: 0,
    teifaNum: 0, teifaDen: 0, teipNum: 0, teipDen: 0
  });

  // Identifica usinas que possuem UGs modernizadas (para comparação justa Modernizadas vs Não Modernizadas)
  const plantsWithModernizedUgs = new Set(
    [...unitsById.values()].filter((u) => u.modernized).map((u) => u.plantId)
  );

  for (const r of sagerMonthlyRaw) {
    const plantId = Number(r.plantId);
    const unitId = Number(r.unitId);
    const year = Number(r.ano);
    const month = Number(r.mes);
    const unit = unitsById.get(unitId);
    const power = Number(r.powerMw) || unit?.powerMw || 1;

    addHourAcc(totalsHours, r, power);

    if (!hoursByPlant.has(plantId)) hoursByPlant.set(plantId, createHourAcc());
    addHourAcc(hoursByPlant.get(plantId), r, power);

    if (!hoursByUnit.has(unitId)) hoursByUnit.set(unitId, createHourAcc());
    addHourAcc(hoursByUnit.get(unitId), r, power);

    const bucketKey = filters.granularity === 'quarter'
      ? formatQuarterKey(year, month)
      : formatYearMonth(year, month);
    const bucketLabel = filters.granularity === 'quarter'
      ? formatQuarterLabel(year, month)
      : formatShortMonthLabel(year, month);
    if (!hoursByBucket.has(bucketKey)) {
      hoursByBucket.set(bucketKey, { key: bucketKey, label: bucketLabel, ...createHourAcc() });
    }
    addHourAcc(hoursByBucket.get(bucketKey), r, power);

    // Comparativo modernização (somente usinas que têm mix de UGs modernizadas e não modernizadas)
    if (unit && plantsWithModernizedUgs.has(plantId)) {
      const grp = unit.modernized ? hoursByModGroup.modernized : hoursByModGroup.nonModernized;
      const hs = Number(r.hs) || 0;
      const hp = Number(r.hp) || 0;
      const hdfHedf = (Number(r.hdf) || 0) + (Number(r.hedf) || 0);
      const hdce = Number(r.hdce) || 0;
      const hrd = Number(r.hrd) || 0;
      grp.hs += hs;
      grp.hp += hp;
      grp.hdfHedf += hdfHedf;
      grp.teifaNum += power * hdfHedf;
      grp.teifaDen += power * (hdfHedf + hs + hdce + hrd);
      grp.unitIds.add(unitId);
    }
  }

  // Processamento dos eventos de falha
  const events = [];
  const durations = [];
  const sysMap = new Map();
  const rootCauseMap = new Map();
  const equipMap = new Map();
  const modeMap = new Map();
  const originMap = new Map();
  const eventsByPlant = new Map();
  const eventsByUnit = new Map();
  const eventsByBucket = new Map();
  const modEvents = {
    modernized: { failures: 0, hours: 0, dau: 0, dem: 0, dur: 0 },
    nonModernized: { failures: 0, hours: 0, dau: 0, dem: 0, dur: 0 }
  };

  let dauCount = 0;
  let demCount = 0;
  let durCount = 0;
  let classifiedCount = 0;
  let validatedCount = 0;
  let countedCtgEvents = 0;
  let totalEventDurationHours = 0;
  let totalEnergyMwh = 0;
  let totalAjiImpactBrl = 0;
  let totalAjiDeltaIdPct = 0;
  let ajiEventsCount = 0;

  function bumpAgg(map, key, durationHours, stateCode, energyMwh, ajiImpactBrl = null) {
    if (!map.has(key)) {
      map.set(key, { name: key, failures: 0, hours: 0, energyMwh: 0, ajiImpactBrl: 0, hasAji: false, dau: 0, dem: 0, dur: 0 });
    }
    const item = map.get(key);
    item.failures += 1;
    item.hours += durationHours;
    item.energyMwh += energyMwh;
    if (ajiImpactBrl !== null) {
      item.ajiImpactBrl += ajiImpactBrl;
      item.hasAji = true;
    }
    if (stateCode === 'DAU') item.dau += 1;
    else if (stateCode === 'DEM') item.dem += 1;
    else if (stateCode === 'DUR') item.dur += 1;
  }

  for (const e of eventsRaw) {
    const started = e.started ? new Date(e.started) : null;
    const finished = e.finished ? new Date(e.finished) : null;
    if (!started || Number.isNaN(started.getTime())) continue;

    const rawDuration = e.durationHours != null ? Number(e.durationHours) : 0;
    const durationHours = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;
    const stateCode = normalizeText(e.state).toUpperCase() || 'OUT';
    const originCode = normalizeText(e.origin).toUpperCase() || 'N/I';
    const plantId = Number(e.plantId);
    if (allowedPlants && !allowedPlants.has(plantId)) continue;
    const unitId = Number(e.unitId);
    const unit = unitsById.get(unitId);
    const plant = plantsById.get(plantId);
    const powerMw = Number(e.unitPower) || unit?.powerMw || 0;
    const startedIso = started.toISOString();

    const energyMwh = powerMw * durationHours;
    const impactToAvailability = computeAvailabilityImpact(started, durationHours, powerMw, plant);
    const ajiImpactBrl = (plant?.ajiEligible && impactToAvailability != null && plant.ajiGagUpdatedBrl != null)
      ? finEngine.calculateAjiIndexDeltaImpact({
        cod_ceg: plant.codCeg,
        delta_id: -(impactToAvailability / 100),
        gag_brl_ano: plant.ajiGagUpdatedBrl,
        fator_precisao: 'FULL'
      })
      : null;

    const systemName = cleanClassification(e.systemName);
    const equipmentName = cleanClassification(e.equipmentName);
    const failureModeName = cleanClassification(e.failureModeName);
    const rootCauseType = cleanClassification(e.rootCauseType);
    const countedCTG = Boolean(e.countedCTG);
    const validated = Boolean(systemName && rootCauseType && equipmentName && failureModeName);

    if (filters.system) {
      const targetSys = filters.system.toLowerCase();
      const actualSys = (systemName || UNCLASSIFIED_LABEL).toLowerCase();
      if (actualSys !== targetSys) continue;
    }

    if (stateCode === 'DAU') dauCount += 1;
    else if (stateCode === 'DEM') demCount += 1;
    else if (stateCode === 'DUR') durCount += 1;

    if (systemName) classifiedCount += 1;
    if (validated) validatedCount += 1;
    if (countedCTG) countedCtgEvents += 1;

    totalEventDurationHours += durationHours;
    totalEnergyMwh += energyMwh;
    if (ajiImpactBrl !== null) {
      totalAjiImpactBrl += ajiImpactBrl;
      totalAjiDeltaIdPct += impactToAvailability;
      ajiEventsCount += 1;
    }
    durations.push(durationHours);

    bumpAgg(sysMap, systemName || UNCLASSIFIED_LABEL, durationHours, stateCode, energyMwh, ajiImpactBrl);
    if (rootCauseType) bumpAgg(rootCauseMap, rootCauseType, durationHours, stateCode, energyMwh, ajiImpactBrl);
    if (equipmentName) bumpAgg(equipMap, equipmentName, durationHours, stateCode, energyMwh, ajiImpactBrl);
    if (failureModeName) bumpAgg(modeMap, failureModeName, durationHours, stateCode, energyMwh, ajiImpactBrl);
    bumpAgg(originMap, originCode, durationHours, stateCode, energyMwh, ajiImpactBrl);

    // Por usina
    if (!eventsByPlant.has(plantId)) {
      eventsByPlant.set(plantId, { failures: 0, hours: 0, dau: 0, dem: 0, dur: 0, energyMwh: 0, ajiImpactBrl: 0, hasAji: false });
    }
    const ep = eventsByPlant.get(plantId);
    ep.failures += 1;
    ep.hours += durationHours;
    ep.energyMwh += energyMwh;
    if (ajiImpactBrl !== null) {
      ep.ajiImpactBrl += ajiImpactBrl;
      ep.hasAji = true;
    }
    if (stateCode === 'DAU') ep.dau += 1;
    else if (stateCode === 'DEM') ep.dem += 1;
    else if (stateCode === 'DUR') ep.dur += 1;

    // Por UG
    if (!eventsByUnit.has(unitId)) {
      eventsByUnit.set(unitId, { failures: 0, hours: 0, dau: 0, dem: 0, dur: 0, energyMwh: 0, ajiImpactBrl: 0, hasAji: false, sysCounts: new Map() });
    }
    const eu = eventsByUnit.get(unitId);
    eu.failures += 1;
    eu.hours += durationHours;
    eu.energyMwh += energyMwh;
    if (ajiImpactBrl !== null) {
      eu.ajiImpactBrl += ajiImpactBrl;
      eu.hasAji = true;
    }
    if (stateCode === 'DAU') eu.dau += 1;
    else if (stateCode === 'DEM') eu.dem += 1;
    else if (stateCode === 'DUR') eu.dur += 1;
    if (systemName) {
      eu.sysCounts.set(systemName, (eu.sysCounts.get(systemName) || 0) + 1);
    }

    // Por bucket temporal
    const yr = started.getUTCFullYear();
    const mo = started.getUTCMonth() + 1;
    const bKey = filters.granularity === 'quarter' ? formatQuarterKey(yr, mo) : formatYearMonth(yr, mo);
    const bLabel = filters.granularity === 'quarter' ? formatQuarterLabel(yr, mo) : formatShortMonthLabel(yr, mo);
    if (!eventsByBucket.has(bKey)) {
      eventsByBucket.set(bKey, { key: bKey, label: bLabel, failures: 0, hours: 0, dau: 0, dem: 0, dur: 0 });
    }
    const eb = eventsByBucket.get(bKey);
    eb.failures += 1;
    eb.hours += durationHours;
    if (stateCode === 'DAU') eb.dau += 1;
    else if (stateCode === 'DEM') eb.dem += 1;
    else if (stateCode === 'DUR') eb.dur += 1;

    // Modernizadas vs Não Modernizadas (em usinas mistas)
    if (unit && plantsWithModernizedUgs.has(plantId)) {
      const mgrp = unit.modernized ? modEvents.modernized : modEvents.nonModernized;
      mgrp.failures += 1;
      mgrp.hours += durationHours;
      if (stateCode === 'DAU') mgrp.dau += 1;
      else if (stateCode === 'DEM') mgrp.dem += 1;
      else if (stateCode === 'DUR') mgrp.dur += 1;
    }

    events.push({
      id: Number(e.eventId),
      sagerId: e.sagerId != null && Number(e.sagerId) > 0 ? Number(e.sagerId) : null,
      sagerNumber: normalizeText(e.sagerNumber) || '—',
      plantId,
      codCeg: plant?.codCeg || null,
      ajiEligible: Boolean(plant?.ajiEligible),
      plantAcronym: plant?.acronym || normalizeText(e.plantAcronym),
      plantShortName: plant?.shortName || normalizeText(e.plantShortName),
      complex: plant?.complex || '',
      unitId,
      unitName: unit?.name || normalizeText(e.unitName),
      started: startedIso,
      finished: finished && !Number.isNaN(finished.getTime()) ? finished.toISOString() : null,
      durationHours: round(durationHours, 2),
      energyMwh: round(energyMwh, 1),
      ajiImpactBrl: ajiImpactBrl !== null ? round(ajiImpactBrl, 2) : null,
      ajiGagUpdatedBrl: plant?.ajiGagUpdatedBrl ?? null,
      ajiGagCycleLabel: plant?.ajiGagCycleLabel ?? null,
      impactToAvailability,
      state: stateCode,
      origin: originCode,
      condition: normalizeText(e.condition) || '—',
      countedCTG,
      validated,
      ...(filters.forBank ? {
        defectTypeId: e.defectTypeId
      } : {}),
      system: systemName || UNCLASSIFIED_LABEL,
      equipment: equipmentName || '—',
      failureMode: failureModeName || '—',
      rootCauseType: rootCauseType || '—',
      occurrence: normalizeText(e.occurrence),
      rootCauseText: normalizeText(e.rootCauseText),
      comments: normalizeText(e.comments),
      ropNumber: normalizeText(e.ropNumber),
      ropLink: normalizeText(e.ropLink),
      chtFalha: e.chtFalha != null && Number(e.chtFalha) > 0 ? round(Number(e.chtFalha), 0) : null
    });
  }

  // KPIs consolidados
  const totalFailures = events.length;
  durations.sort((a, b) => a - b);
  const forcedHoursSager = totalsHours.hdf + totalsHours.hedf;
  const mtbfOperating = totalFailures > 0 && totalsHours.hs > 0 ? totalsHours.hs / totalFailures : null;
  const mtbfCalendar = totalFailures > 0 && totalsHours.hp > 0 ? totalsHours.hp / totalFailures : null;
  const mttrMean = totalFailures > 0 ? totalEventDurationHours / totalFailures : null;
  const mttrMedian = percentile(durations, 0.5);
  const mttrP90 = percentile(durations, 0.9);
  const unitYears = totalsHours.hp > 0 ? totalsHours.hp / 8760 : 0;
  const failureRatePerUnitYear = unitYears > 0 ? totalFailures / unitYears : null;
  const failureRatePer1000h = totalsHours.hs > 0 ? (totalFailures / totalsHours.hs) * 1000 : null;
  const teifaPeriodPct = totalsHours.teifaDen > 0 ? (totalsHours.teifaNum / totalsHours.teifaDen) * 100 : null;
  const teipPeriodPct = totalsHours.teipDen > 0 ? (totalsHours.teipNum / totalsHours.teipDen) * 100 : null;
  const availabilityPeriodPct = teifaPeriodPct !== null && teipPeriodPct !== null
    ? (1 - teifaPeriodPct / 100) * (1 - teipPeriodPct / 100) * 100
    : null;
  const reliability30dPct = mtbfOperating && mtbfOperating > 0
    ? Math.exp(-720 / mtbfOperating) * 100
    : (totalsHours.hs > 0 && totalFailures === 0 ? 100 : null);

  // Pareto de Sistemas (classificados separados de não classificados para análise limpa)
  const unclassifiedEntry = sysMap.get(UNCLASSIFIED_LABEL) || null;
  const classifiedSystems = [...sysMap.values()].filter((s) => s.name !== UNCLASSIFIED_LABEL);
  const totalClassifiedFailures = classifiedSystems.reduce((sum, s) => sum + s.failures, 0);
  const totalClassifiedHours = classifiedSystems.reduce((sum, s) => sum + s.hours, 0);

  const buildPareto = (items, sortField) => {
    const ordered = [...items].sort((a, b) => b[sortField] - a[sortField] || b.failures - a.failures);
    const denomFail = ordered.reduce((s, x) => s + x.failures, 0) || 1;
    const denomHours = ordered.reduce((s, x) => s + x.hours, 0) || 1;
    let accFail = 0;
    let accHours = 0;
    return ordered.map((s) => {
      accFail += s.failures;
      accHours += s.hours;
      return {
        name: s.name,
        failures: s.failures,
        hours: round(s.hours, 1),
        mttr: s.failures > 0 ? round(s.hours / s.failures, 2) : null,
        energyMwh: round(s.energyMwh, 1),
        ajiImpactBrl: s.hasAji ? round(s.ajiImpactBrl, 2) : null,
        dau: s.dau,
        dem: s.dem,
        dur: s.dur,
        pctFailures: round((s.failures / denomFail) * 100, 1),
        cumPctFailures: round((accFail / denomFail) * 100, 1),
        pctHours: round((s.hours / denomHours) * 100, 1),
        cumPctHours: round((accHours / denomHours) * 100, 1)
      };
    });
  };

  const paretoByFailures = buildPareto(classifiedSystems, 'failures');
  const paretoByHours = buildPareto(classifiedSystems, 'hours');

  // Jack-Knife (Frequência vs MTTR) para sistemas classificados
  const jkSystems = classifiedSystems
    .filter((s) => s.failures > 0 && s.hours > 0)
    .map((s) => ({
      name: s.name,
      failures: s.failures,
      mttr: round(s.hours / s.failures, 2),
      hours: round(s.hours, 1),
      energyMwh: round(s.energyMwh, 1),
      ajiImpactBrl: s.hasAji ? round(s.ajiImpactBrl, 2) : null
    }))
    .sort((a, b) => b.hours - a.hours);

  const jkFreqMedian = percentile(jkSystems.map((s) => s.failures).sort((a, b) => a - b), 0.5);
  const jkMttrMedian = percentile(jkSystems.map((s) => s.mttr).sort((a, b) => a - b), 0.5);

  // Tendência Temporal (mescla buckets de horas e de eventos)
  const allBucketKeys = [...new Set([...hoursByBucket.keys(), ...eventsByBucket.keys()])].sort();
  const trendSeries = allBucketKeys.map((key) => {
    const h = hoursByBucket.get(key);
    const ev = eventsByBucket.get(key);
    const label = h?.label || ev?.label || key;
    const failures = ev?.failures || 0;
    const eventHours = ev?.hours || 0;
    const hs = h?.hs || 0;
    const hp = h?.hp || 0;
    const forcedH = (h?.hdf || 0) + (h?.hedf || 0);
    const teifa = h && h.teifaDen > 0 ? (h.teifaNum / h.teifaDen) * 100 : null;
    const mtbf = failures > 0 && hs > 0 ? hs / failures : null;
    const mttr = failures > 0 ? eventHours / failures : null;
    const rateYear = hp > 0 ? failures / (hp / 8760) : null;
    return {
      key,
      label,
      failures,
      dau: ev?.dau || 0,
      dem: ev?.dem || 0,
      dur: ev?.dur || 0,
      eventHours: round(eventHours, 1),
      forcedHoursSager: round(forcedH, 1),
      hs: round(hs, 1),
      mtbf: round(mtbf, 0),
      mttr: round(mttr, 1),
      failureRateYear: round(rateYear, 2),
      teifaPct: round(teifa, 2)
    };
  });

  // Comparativo por Usina (inclui Benchmark SIN da faixa ONS + Meta CTG + Riscos + SAP)
  const filteredPlants = [...plantsById.values()]
    .filter((p) => (!filters.complex || p.complex === filters.complex) && (!filters.plantId || p.id === filters.plantId))
    .sort((a, b) => a.order - b.order || a.shortName.localeCompare(b.shortName, 'pt-BR'));

  const plantComparison = filteredPlants.map((p) => {
    const h = hoursByPlant.get(p.id);
    const ev = eventsByPlant.get(p.id);
    const failures = ev?.failures || 0;
    const eventHours = ev?.hours || 0;
    const hs = h?.hs || 0;
    const hp = h?.hp || 0;
    const forcedH = (h?.hdf || 0) + (h?.hedf || 0);
    const teifaPeriod = h && h.teifaDen > 0 ? (h.teifaNum / h.teifaDen) * 100 : null;
    const mtbf = failures > 0 && hs > 0 ? hs / failures : null;
    const mttr = failures > 0 ? eventHours / failures : null;
    const rateYear = hp > 0 ? failures / (hp / 8760) : null;
    const goal = goalByPlantId.get(p.id) || null;
    const sap = sapByPlantId.get(p.id) || { h1: 0, h2: 0 };

    return {
      plantId: p.id,
      acronym: p.acronym,
      name: p.shortName,
      complex: p.complex,
      turbine: p.turbine,
      nrUgs: p.nrUgs,
      powerMw: round(p.powerMw, 1),
      failures,
      dau: ev?.dau || 0,
      dem: ev?.dem || 0,
      dur: ev?.dur || 0,
      eventHours: round(eventHours, 1),
      forcedHoursSager: round(forcedH, 1),
      hs: round(hs, 0),
      mtbf: round(mtbf, 0),
      mttr: round(mttr, 1),
      failureRateYear: round(rateYear, 2),
      teifaPeriodPct: round(teifaPeriod, 2),
      teifa60mOnsPct: round(p.teifa60mOnsPct, 2),
      sinFaixa: p.sinFaixa,
      sinBandLabel: p.sinBandLabel,
      sinBandTeifaPct: round(p.sinBandTeifaPct, 2),
      ctgGoal100: goal?.goal100 ?? null,
      openRisks: openRisksByPlantId.get(p.id) || 0,
      sapH1: sap.h1,
      sapH2: sap.h2,
      energyMwh: round(ev?.energyMwh || 0, 0),
      ajiEligible: p.ajiEligible,
      ajiImpactBrl: p.ajiEligible ? round(ev?.ajiImpactBrl || 0, 2) : null
    };
  });

  // Ranking "Bad Actors" por UG
  const filteredUnits = [...unitsById.values()].filter((u) =>
    (!filters.complex || u.complex === filters.complex)
    && (!filters.plantId || u.plantId === filters.plantId)
    && (!filters.unitId || u.id === filters.unitId)
  );

  const unitRanking = filteredUnits.map((u) => {
    const h = hoursByUnit.get(u.id);
    const ev = eventsByUnit.get(u.id);
    const failures = ev?.failures || 0;
    const eventHours = ev?.hours || 0;
    const hs = h?.hs || 0;
    const hp = h?.hp || 0;
    const forcedH = (h?.hdf || 0) + (h?.hedf || 0);
    const teifa = h && h.teifaDen > 0 ? (h.teifaNum / h.teifaDen) * 100 : null;
    const mtbf = failures > 0 && hs > 0 ? hs / failures : null;
    const mttr = failures > 0 ? eventHours / failures : null;
    const rateYear = hp > 0 ? failures / (hp / 8760) : null;
    let topSystem = '—';
    if (ev?.sysCounts?.size) {
      topSystem = [...ev.sysCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
    return {
      plantId: u.plantId,
      plantAcronym: u.plantAcronym,
      plantShortName: u.plantShortName,
      complex: u.complex,
      unitId: u.id,
      unitName: u.name,
      turbine: u.turbine,
      powerMw: round(u.powerMw, 1),
      modernized: u.modernized,
      chtAtual: u.chtAtual != null ? round(u.chtAtual, 0) : null,
      failures,
      dau: ev?.dau || 0,
      dem: ev?.dem || 0,
      dur: ev?.dur || 0,
      eventHours: round(eventHours, 1),
      forcedHoursSager: round(forcedH, 1),
      hs: round(hs, 0),
      mtbf: round(mtbf, 0),
      mttr: round(mttr, 1),
      failureRateYear: round(rateYear, 2),
      teifaPct: round(teifa, 2),
      energyMwh: round(ev?.energyMwh || 0, 0),
      ajiImpactBrl: ev?.hasAji ? round(ev.ajiImpactBrl, 2) : null,
      topSystem,
      openRisksPlant: openRisksByPlantId.get(u.plantId) || 0
    };
  }).sort((a, b) => b.failures - a.failures || b.eventHours - a.eventHours || a.plantShortName.localeCompare(b.plantShortName, 'pt-BR'));

  // Top Causas Raiz, Equipamentos, Modos de Falha, Origens
  const formatTopList = (map, limit = 12) => {
    const rows = [...map.values()].sort((a, b) => b.failures - a.failures || b.hours - a.hours);
    const denom = rows.reduce((s, x) => s + x.failures, 0) || 1;
    return rows.slice(0, limit).map((item) => ({
      name: item.name,
      failures: item.failures,
      hours: round(item.hours, 1),
      mttr: item.failures > 0 ? round(item.hours / item.failures, 1) : null,
      pct: round((item.failures / denom) * 100, 1)
    }));
  };

  const originBreakdown = [...originMap.values()]
    .sort((a, b) => b.failures - a.failures)
    .map((o) => ({
      code: o.name,
      label: ORIGIN_LABELS[o.name] || (o.name === 'N/I' ? 'Não informada no SAGER' : o.name),
      failures: o.failures,
      hours: round(o.hours, 1),
      pct: totalFailures > 0 ? round((o.failures / totalFailures) * 100, 1) : 0
    }));

  // Comparativo UGs Modernizadas vs Não Modernizadas (Ilha Solteira + Jupiá)
  const buildModStats = (hGrp, eGrp, label) => {
    const unitYrs = hGrp.hp > 0 ? hGrp.hp / 8760 : 0;
    return {
      label,
      units: hGrp.unitIds.size,
      failures: eGrp.failures,
      hours: round(eGrp.hours, 1),
      hs: round(hGrp.hs, 0),
      mtbf: eGrp.failures > 0 && hGrp.hs > 0 ? round(hGrp.hs / eGrp.failures, 0) : null,
      mttr: eGrp.failures > 0 ? round(eGrp.hours / eGrp.failures, 1) : null,
      failureRateYear: unitYrs > 0 ? round(eGrp.failures / unitYrs, 2) : null,
      teifaPct: hGrp.teifaDen > 0 ? round((hGrp.teifaNum / hGrp.teifaDen) * 100, 2) : null
    };
  };

  const modernizationComparison = {
    available: hoursByModGroup.modernized.unitIds.size > 0 && hoursByModGroup.nonModernized.unitIds.size > 0,
    scopeNote: 'Comparativo pareado em Ilha Solteira e Jupiá (usinas com UGs modernizadas e originais)',
    modernized: buildModStats(hoursByModGroup.modernized, modEvents.modernized, 'UGs Modernizadas'),
    nonModernized: buildModStats(hoursByModGroup.nonModernized, modEvents.nonModernized, 'UGs Originais')
  };

  // Catálogo de filtros para o front-end
  const allPlantsList = [...plantsById.values()].sort((a, b) => a.order - b.order);
  const complexes = [...new Set(allPlantsList.map((p) => p.complex).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const currentYear = getSaoPauloNow().year;
  const years = [];
  for (let y = currentYear; y >= 2016; y -= 1) years.push(y);

  // Benchmark SIN ponderado para o recorte atual
  let sinTeifaWeightNum = 0;
  let sinTeifaWeightDen = 0;
  for (const p of filteredPlants) {
    if (p.sinBandTeifaPct != null && p.powerMw > 0) {
      sinTeifaWeightNum += p.sinBandTeifaPct * p.powerMw;
      sinTeifaWeightDen += p.powerMw;
    }
  }
  const sinBenchmarkTeifaPct = sinTeifaWeightDen > 0 ? sinTeifaWeightNum / sinTeifaWeightDen : null;

  const filteredEligiblePlants = filteredPlants.filter((p) => p.ajiEligible);
  const hasAjiEligiblePlants = filteredEligiblePlants.length > 0;
  const singleEligiblePlant = filteredEligiblePlants.length === 1 ? filteredEligiblePlants[0] : null;

  return {
    meta: {
      period: filters.period,
      periodLabel: filters.label,
      scope: filters.scope,
      startDate: filters.startDate.toISOString().slice(0, 10),
      endDate: new Date(filters.endDate.getTime() - 86400000).toISOString().slice(0, 10),
      granularity: filters.granularity,
      onsBaseMonth: onsBench.mesBase,
      generatedAt: new Date().toISOString()
    },
    catalogs: {
      years,
      complexes,
      plants: allPlantsList.map((p) => ({
        id: p.id,
        acronym: p.acronym,
        name: p.shortName,
        complex: p.complex,
        units: p.units.map((u) => ({ id: u.id, name: u.name, powerMw: u.powerMw, modernized: u.modernized }))
      })),
      ...(filters.forBank ? { defectTypes: sqlResult.recordsets[9] || [] } : {}),
      systems: systemsCatalogRaw.map((r) => normalizeText(r.name)).filter((n) => n && !isPlaceholder(n))
    },
    kpis: {
      totalFailures,
      dauCount,
      demCount,
      durCount,
      countedCtgEvents,
      classifiedCount,
      validatedCount,
      classificationRatePct: totalFailures > 0 ? round((classifiedCount / totalFailures) * 100, 1) : 0,
      validationRatePct: totalFailures > 0 ? round((validatedCount / totalFailures) * 100, 1) : 0,
      mtbfOperatingHours: round(mtbfOperating, 0),
      mtbfCalendarHours: round(mtbfCalendar, 0),
      mttrMeanHours: round(mttrMean, 2),
      mttrMedianHours: round(mttrMedian, 2),
      mttrP90Hours: round(mttrP90, 1),
      failureRatePerUnitYear: round(failureRatePerUnitYear, 2),
      failureRatePer1000h: round(failureRatePer1000h, 3),
      eventDurationHours: round(totalEventDurationHours, 1),
      forcedHoursSager: round(forcedHoursSager, 1),
      operatingHours: round(totalsHours.hs, 0),
      calendarHours: round(totalsHours.hp, 0),
      teifaPeriodPct: round(teifaPeriodPct, 2),
      teipPeriodPct: round(teipPeriodPct, 2),
      availabilityPeriodPct: round(availabilityPeriodPct, 2),
      sinBenchmarkTeifaPct: round(sinBenchmarkTeifaPct, 2),
      reliability30dPct: round(reliability30dPct, 1),
      energyNotAvailableMwh: round(totalEnergyMwh, 0),
      hasAjiEligiblePlants,
      ajiEligiblePlants: filteredEligiblePlants.map((p) => p.shortName),
      ajiFinancialImpactBrl: hasAjiEligiblePlants ? round(totalAjiImpactBrl, 2) : null,
      ajiDeltaIdPct: singleEligiblePlant ? round(-totalAjiDeltaIdPct, 4) : null,
      ajiGagUpdatedBrl: singleEligiblePlant ? singleEligiblePlant.ajiGagUpdatedBrl : null,
      ajiGagCycleLabel: filteredEligiblePlants[0]?.ajiGagCycleLabel ?? null,
      ajiEventsCount,
      unitYears: round(unitYears, 1)
    },
    pareto: {
      byFailures: paretoByFailures.slice(0, 15),
      byHours: paretoByHours.slice(0, 15),
      totalClassifiedFailures,
      totalClassifiedHours: round(totalClassifiedHours, 1),
      unclassifiedFailures: unclassifiedEntry?.failures || 0,
      unclassifiedHours: round(unclassifiedEntry?.hours || 0, 1)
    },
    jackKnife: {
      systems: jkSystems,
      medianFailures: round(jkFreqMedian, 1),
      medianMttr: round(jkMttrMedian, 1)
    },
    trendSeries,
    plantComparison,
    topRootCauses: formatTopList(rootCauseMap, 12),
    topEquipments: formatTopList(equipMap, 12),
    topFailureModes: formatTopList(modeMap, 12),
    originBreakdown,
    modernizationComparison,
    reliabilityPyramid: {
      sapDefectsH1: totalSapH1,
      sapFailuresH2: totalSapH2,
      openRisks: totalOpenRisks,
      criticalOpenRisks: totalCriticalOpenRisks,
      predictiveAnomalies: totalPredAnorm,
      forcedOutages: totalFailures,
      intempestiveOutages: dauCount + demCount,
      topRiskSystems: [...risksBySystem.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, count]) => ({ name, count }))
    },
    unitRanking,
    events: filters.forBank ? events : events.slice(0, 500),
    totalEventsCount: events.length,
    dataAudit: {
      sagerCoverage: '2001–atual (353 mil eventos operacionais por UG)',
      desligForcadoCoverage: '2016–atual (análise técnica: Sistema, Equipamento, Modo de Falha, Causa Raiz, ROP)',
      onsBaseMonth: onsBench.mesBase,
      sapCoverage: 'Jun/2021–atual (Notas H1 Defeito e H2 Falha)',
      risksCoverage: '2024–atual (Controle de Riscos por UHE e Sistema)',
      missingClassificationCount: totalFailures - classifiedCount
    }
  };
}

async function queryFailureDatabase(pool, filters) {
  const req = pool.request()
    .input('startDate', sql.DateTime2, filters.startDate)
    .input('endDate', sql.DateTime2, filters.endDate)
    .input('goalYear', sql.Int, filters.goalYear)
    .input('complex', sql.NVarChar(100), filters.complex)
    .input('plantId', sql.Int, filters.plantId)
    .input('unitId', sql.Int, filters.unitId)
    .input('scope', sql.VarChar(20), filters.scope)
    .input('countedCTG', sql.Bit, filters.countedCTG);

  const ctgCondition = `(@countedCTG IS NULL OR F.CONTABILIZADO_CTG = @countedCTG
        OR (@countedCTG = 0 AND F.CONTABILIZADO_CTG IS NULL))`;
  const eventsSql = filters.scope === 'ctg'
    ? `
      SELECT
        F.ID AS eventId,
        F.SAGER_ID AS sagerId,
        COALESCE(SG.NUMERO_ONS, F.SAGER_NR, '') AS sagerNumber,
        A.UHE_ID AS plantId,
        U.SIGLA AS plantAcronym,
        U.NOME_CURTO AS plantShortName,
        F.ATIVO_UHE_ID AS unitId,
        A.NOME AS unitName,
        CAST(ISNULL(G.POTENCIA, 0) AS float) AS unitPower,
        F.DATA_INICIO AS started,
        COALESCE(F.DATA_FINAL, @endDate) AS finished,
        DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @endDate THEN @endDate ELSE F.DATA_FINAL END) / 60.0 AS durationHours,
        RTRIM(COALESCE(SE.ESTADO, FE.SIGLA, '')) AS state,
        RTRIM(ISNULL(SO.ORIGEM, '')) AS origin,
        RTRIM(ISNULL(SC.CONDICAO, '')) AS condition,
        CAST(ISNULL(F.CONTABILIZADO_CTG, 0) AS bit) AS countedCTG,
        ISNULL(S.SISTEMA_PT, '') AS systemName,
        ISNULL(EQ.EQUIPAMENTO_PT, '') AS equipmentName,
        ISNULL(MF.MODO_PT, '') AS failureModeName,
        ISNULL(CR.CAUSA_RAIZ_TIPO_PT, '') AS rootCauseType,
        ISNULL(F.OCORRENCIA, '') AS occurrence,
        ISNULL(F.CAUSA_RAIZ, '') AS rootCauseText,
        ISNULL(SG.COMENTARIOS, '') AS comments,
        ISNULL(F.ROP_NUMERO, '') AS ropNumber,
        ISNULL(F.ROP_LINK, '') AS ropLink,
        F.CHT_FALHA AS chtFalha,
        F.TIPO_DEFEITO AS defectTypeId
      FROM dbo.PERF_DESLIG_FORCADO F
      INNER JOIN dbo.ENG_ATIVOS_UHE A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.ENG_UGS G ON G.UG_COD = F.ATIVO_UHE_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_ESTADOS FE ON FE.ESTADO_ID = F.ESTADO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS S ON S.SISTEMA_ID = F.SISTEMA_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ ON EQ.ID = F.EQUIPAMENTO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MODO_FALHAS MF ON MF.ID = F.MODO_FALHA_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ CR ON CR.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      LEFT JOIN dbo.PERF_ONS_SAGER SG ON SG.ID = F.SAGER_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_ESTADO SE ON SE.ESTADO_ID = SG.ESTADO_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_ORIGEM SO ON SO.ORIGEM_ID = SG.ORIGEM_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_CONDICAO SC ON SC.CONDICAO_ID = SG.CONDICAO_ID
      WHERE F.DATA_INICIO >= @startDate
        AND F.DATA_INICIO < @endDate
        AND ${ctgCondition}
        AND (@complex IS NULL OR U.POLO_NOME = @complex)
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
      ORDER BY F.DATA_INICIO DESC
      OPTION (RECOMPILE);
    `
    : `
      ;WITH InicioEvento AS (
        SELECT
          SG.ID,
          SG.NUMERO_ONS,
          SG.UG_ID,
          SG.DATA_INICIO_VERIFICADA,
          SG.ORIGEM_ID,
          SG.CONDICAO_ID,
          SG.COMENTARIOS,
          ATV.UHE_ID,
          ATV.NOME AS unitName,
          U.SIGLA AS plantAcronym,
          U.NOME_CURTO AS plantShortName,
          RTRIM(E.ESTADO) AS stateCode
        FROM dbo.PERF_ONS_SAGER SG
        INNER JOIN dbo.ENG_ATIVOS_UHE ATV ON SG.UG_ID = ATV.ATIVO_UHE_ID
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = ATV.UHE_ID AND U.ATIVO = 1
        INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E ON E.ESTADO_ID = SG.ESTADO_ID
        OUTER APPLY (
          SELECT TOP (1) RTRIM(SE2.ESTADO) AS estadoAnterior
          FROM dbo.PERF_ONS_SAGER S2
          INNER JOIN dbo.PERF_ONS_SAGER_ESTADO SE2 ON SE2.ESTADO_ID = S2.ESTADO_ID
          WHERE S2.UG_ID = SG.UG_ID
            AND ISNULL(S2.EXCLUIR, 0) = 0
            AND (S2.DATA_INICIO_VERIFICADA < SG.DATA_INICIO_VERIFICADA
              OR (S2.DATA_INICIO_VERIFICADA = SG.DATA_INICIO_VERIFICADA AND S2.ID < SG.ID))
          ORDER BY S2.DATA_INICIO_VERIFICADA DESC, S2.ID DESC
        ) PREV
        WHERE SG.DATA_INICIO_VERIFICADA >= @startDate
          AND SG.DATA_INICIO_VERIFICADA < @endDate
          AND ISNULL(SG.EXCLUIR, 0) = 0
          AND RTRIM(E.ESTADO) IN ('DAU', 'DEM', 'DUR')
          AND (PREV.estadoAnterior IS NULL OR PREV.estadoAnterior NOT IN ('DAU', 'DEM', 'DUR'))
          AND (@complex IS NULL OR U.POLO_NOME = @complex)
          AND (@plantId IS NULL OR ATV.UHE_ID = @plantId)
          AND (@unitId IS NULL OR SG.UG_ID = @unitId)
      )
      SELECT
        SG.ID AS eventId,
        SG.ID AS sagerId,
        ISNULL(SG.NUMERO_ONS, '') AS sagerNumber,
        SG.UHE_ID AS plantId,
        SG.plantAcronym,
        SG.plantShortName,
        SG.UG_ID AS unitId,
        SG.unitName,
        CAST(ISNULL(G.POTENCIA, 0) AS float) AS unitPower,
        SG.DATA_INICIO_VERIFICADA AS started,
        COALESCE(
          LIG.DATA_INICIO_VERIFICADA,
          CASE WHEN @endDate < DATEADD(DAY, 1, CAST(EOMONTH(SG.DATA_INICIO_VERIFICADA) AS DATETIME2))
            THEN @endDate
            ELSE DATEADD(DAY, 1, CAST(EOMONTH(SG.DATA_INICIO_VERIFICADA) AS DATETIME2))
          END
        ) AS finished,
        DATEDIFF(
          MINUTE,
          SG.DATA_INICIO_VERIFICADA,
          COALESCE(
            LIG.DATA_INICIO_VERIFICADA,
            CASE WHEN @endDate < DATEADD(DAY, 1, CAST(EOMONTH(SG.DATA_INICIO_VERIFICADA) AS DATETIME2))
              THEN @endDate
              ELSE DATEADD(DAY, 1, CAST(EOMONTH(SG.DATA_INICIO_VERIFICADA) AS DATETIME2))
            END
          )
        ) / 60.0 AS durationHours,
        SG.stateCode AS state,
        RTRIM(ISNULL(ORG.ORIGEM, '')) AS origin,
        RTRIM(ISNULL(COND.CONDICAO, '')) AS condition,
        CAST(ISNULL(F.CONTABILIZADO_CTG, 0) AS bit) AS countedCTG,
        ISNULL(S.SISTEMA_PT, '') AS systemName,
        ISNULL(EQ.EQUIPAMENTO_PT, '') AS equipmentName,
        ISNULL(MF.MODO_PT, '') AS failureModeName,
        ISNULL(CR.CAUSA_RAIZ_TIPO_PT, '') AS rootCauseType,
        ISNULL(F.OCORRENCIA, '') AS occurrence,
        ISNULL(F.CAUSA_RAIZ, '') AS rootCauseText,
        ISNULL(SG.COMENTARIOS, '') AS comments,
        ISNULL(F.ROP_NUMERO, '') AS ropNumber,
        ISNULL(F.ROP_LINK, '') AS ropLink,
        F.CHT_FALHA AS chtFalha,
        F.TIPO_DEFEITO AS defectTypeId
      FROM InicioEvento SG
      LEFT JOIN dbo.ENG_UGS G ON G.UG_COD = SG.UG_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_ORIGEM ORG ON ORG.ORIGEM_ID = SG.ORIGEM_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_CONDICAO COND ON COND.CONDICAO_ID = SG.CONDICAO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO F ON F.SAGER_ID = SG.ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS S ON S.SISTEMA_ID = F.SISTEMA_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ ON EQ.ID = F.EQUIPAMENTO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MODO_FALHAS MF ON MF.ID = F.MODO_FALHA_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ CR ON CR.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      OUTER APPLY (
        SELECT TOP (1) SG2.DATA_INICIO_VERIFICADA
        FROM dbo.PERF_ONS_SAGER SG2
        INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E2 ON E2.ESTADO_ID = SG2.ESTADO_ID
        WHERE SG2.UG_ID = SG.UG_ID
          AND ISNULL(SG2.EXCLUIR, 0) = 0
          AND RTRIM(E2.ESTADO) NOT IN ('DAU', 'DEM', 'DUR')
          AND SG2.DATA_INICIO_VERIFICADA > SG.DATA_INICIO_VERIFICADA
        ORDER BY SG2.DATA_INICIO_VERIFICADA, SG2.ID
      ) LIG
      WHERE (@scope <> 'intempestivas' OR SG.stateCode IN ('DAU', 'DEM'))
        AND (@scope <> 'gum' OR RTRIM(ISNULL(ORG.ORIGEM, '')) = 'GUM')
        AND ${ctgCondition}
      ORDER BY SG.DATA_INICIO_VERIFICADA DESC
      OPTION (RECOMPILE);
    `;

  return req.query(`
    -- 0. Usinas ativas
    SELECT
      U.UP_COD AS plantId,
      U.ORDEM AS plantOrder,
      U.SIGLA AS acronym,
      U.PREFIXO AS prefix,
      U.NOME AS name,
      U.NOME_CURTO AS shortName,
      U.ONS_NAME AS onsName,
      U.POLO_NOME AS complexName,
      U.POTENCIA AS powerMw,
      U.NR_UGS AS nrUgs,
      U.NR_UGS_ONS AS nrUgsOns,
      U.MODELO_TURBINA AS turbine,
      U.GARANTIA_FISICA AS physicalGuarantee,
      U.INICIO_OPERACAO AS startYear
    FROM dbo.ENG_UHES U
    WHERE U.ATIVO = 1
    ORDER BY CASE WHEN U.ORDEM IS NULL THEN 1 ELSE 0 END, U.ORDEM, U.NOME;

    -- 1. Unidades geradoras ativas
    SELECT
      A.UHE_ID AS plantId,
      A.ATIVO_UHE_ID AS unitId,
      A.NOME AS unitName,
      G.POTENCIA AS powerMw,
      ISNULL(G.MODERNIZADA, 0) AS modernized,
      G.CHT_ATUAL AS chtAtual
    FROM dbo.ENG_ATIVOS_UHE A
    INNER JOIN dbo.ENG_UGS G ON G.UG_COD = A.ATIVO_UHE_ID
    INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
    ORDER BY A.UHE_ID, A.NOME, A.ATIVO_UHE_ID;

    -- 2. Horas SAGER mensais por UG (HS, HP, HDF, HEDF, HDP, HEDP, HRD, HDCE)
    SELECT
      A.UHE_ID AS plantId,
      P.ATIVO_UHE_ID AS unitId,
      YEAR(P.INICIO) AS ano,
      MONTH(P.INICIO) AS mes,
      CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw,
      MAX(ISNULL(P.HP, 0)) AS hp,
      SUM(ISNULL(P.HS, 0)) AS hs,
      SUM(ISNULL(P.HDF, 0)) AS hdf,
      SUM(ISNULL(P.HEDF, 0)) AS hedf,
      SUM(ISNULL(P.HDP, 0)) AS hdp,
      SUM(ISNULL(P.HEDP, 0)) AS hedp,
      SUM(ISNULL(P.HRD, 0)) AS hrd,
      SUM(ISNULL(P.HDCE, 0)) AS hdce
    FROM dbo.PERF_ONS_SAGER_PARAMETROS P
    INNER JOIN dbo.ENG_ATIVOS_UHE A ON A.ATIVO_UHE_ID = P.ATIVO_UHE_ID
    INNER JOIN dbo.ENG_UHES U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
    LEFT JOIN dbo.ENG_UGS G ON G.UG_COD = P.ATIVO_UHE_ID
    WHERE P.INICIO >= @startDate
      AND P.INICIO < @endDate
      AND (@complex IS NULL OR U.POLO_NOME = @complex)
      AND (@plantId IS NULL OR A.UHE_ID = @plantId)
      AND (@unitId IS NULL OR P.ATIVO_UHE_ID = @unitId)
    GROUP BY A.UHE_ID, P.ATIVO_UHE_ID, YEAR(P.INICIO), MONTH(P.INICIO), G.POTENCIA
    OPTION (RECOMPILE);

    -- 3. Eventos de falha
    ${eventsSql}

    -- 4. Metas anuais CTG de paradas forçadas
    SELECT
      M.UHE_ID AS plantId,
      M.[GOAL 80%] AS goal80,
      M.[GOAL 100%] AS goal100,
      M.[GOAL 120%] AS goal120
    FROM dbo.PERF_METAS_CTG M
    WHERE M.ANO = @goalYear;

    -- 5. Notas SAP H1 (Defeito) e H2 (Falha) no período por UHE
    SELECT
      US.UP_COD AS plantId,
      SUM(CASE WHEN RTRIM(N.TIPO) = 'H1' THEN 1 ELSE 0 END) AS h1Defects,
      SUM(CASE WHEN RTRIM(N.TIPO) = 'H2' THEN 1 ELSE 0 END) AS h2Failures
    FROM dbo.PERF_SAP_NOTAS_MANUT N
    INNER JOIN dbo.ENG_UHE_SAP US ON RTRIM(US.CODIGO_SAP) = RTRIM(N.CENTRO_PLANEJAMENTO)
    INNER JOIN dbo.ENG_UHES U ON U.UP_COD = US.UP_COD AND U.ATIVO = 1
    WHERE RTRIM(N.TIPO) IN ('H1', 'H2')
      AND N.DATA_CRIACAO >= CAST(@startDate AS date)
      AND N.DATA_CRIACAO < CAST(@endDate AS date)
      AND (@complex IS NULL OR U.POLO_NOME = @complex)
      AND (@plantId IS NULL OR US.UP_COD = @plantId)
    GROUP BY US.UP_COD
    OPTION (RECOMPILE);

    -- 6. Riscos abertos por UHE e Sistema (Controle de Riscos)
    SELECT
      R.UHE_ID AS plantId,
      ISNULL(RS.NOME, N'Outros') AS riskSystem,
      COUNT(*) AS openCount,
      SUM(CASE WHEN R.CRITICIDADE = 1 THEN 1 ELSE 0 END) AS criticalCount
    FROM dbo.PERF_CONTROLE_RISCO R
    INNER JOIN dbo.ENG_UHES U ON U.UP_COD = R.UHE_ID AND U.ATIVO = 1
    INNER JOIN dbo.PERF_CONTROLE_RISCO_STATUS ST ON ST.ID = R.STATUS_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_SUBSISTEMAS SUB ON SUB.ID = R.SUBSISTEMA_ID
    LEFT JOIN dbo.PERF_CONTROLE_RISCO_SISTEMAS RS ON RS.ID = SUB.SISTEMA_ID
    WHERE ST.NOME <> N'Concluído'
      AND (@complex IS NULL OR U.POLO_NOME = @complex)
      AND (@plantId IS NULL OR R.UHE_ID = @plantId)
    GROUP BY R.UHE_ID, RS.NOME
    OPTION (RECOMPILE);

    -- 7. Anormalidades Preditivas no período
    SELECT
      AR.UP_COD AS plantId,
      COUNT(*) AS anormCount
    FROM dbo.PRED_ANORMALIDADES_RELATORIOS AR
    INNER JOIN dbo.ENG_UHES U ON U.UP_COD = AR.UP_COD AND U.ATIVO = 1
    WHERE AR.DATA_OCORRENCIA >= CAST(@startDate AS date)
      AND AR.DATA_OCORRENCIA < CAST(@endDate AS date)
      AND (@complex IS NULL OR U.POLO_NOME = @complex)
      AND (@plantId IS NULL OR AR.UP_COD = @plantId)
    GROUP BY AR.UP_COD
    OPTION (RECOMPILE);

    -- 8. Catálogo de sistemas para filtro
    SELECT DISTINCT LTRIM(RTRIM(SISTEMA_PT)) AS name
    FROM dbo.PERF_DESLIG_FORCADO_SISTEMAS
    WHERE NULLIF(LTRIM(RTRIM(SISTEMA_PT)), '') IS NOT NULL
    ORDER BY name;

    ${filters.forBank ? 'SELECT ID AS id, DESCRICAO AS name FROM dbo.PERF_DESLIG_FORCADO_TIPOS_DEFEITOS ORDER BY ID;' : ''}
  `);
}

/**
 * Carrega o formulário completo de classificação de um evento SAGER (qualquer ano),
 * incluindo comentários SAGER, notas SAP (H1/H2) próximas (±3 dias) e sugestão automática.
 */
async function getFailureEventDetail(sagerId) {
  const id = parseOptionalInt(sagerId, 'evento SAGER');
  if (!id) throw Object.assign(new Error('Identificador de evento inválido.'), { statusCode: 400 });

  const form = await getForcedOutageForm(id);
  const pool = await getPool();
  const ctxRes = await pool.request()
    .input('sagerId', sql.Int, id)
    .input('plantId', sql.Int, Number(form.item.plantId))
    .input('started', sql.DateTime2, form.item.started)
    .query(`
      SELECT
        ISNULL(SG.COMENTARIOS, '') AS comments,
        RTRIM(ISNULL(E.ESTADO, '')) AS state,
        RTRIM(ISNULL(O.ORIGEM, '')) AS origin,
        RTRIM(ISNULL(C.CONDICAO, '')) AS condition
      FROM dbo.PERF_ONS_SAGER SG
      LEFT JOIN dbo.PERF_ONS_SAGER_ESTADO E ON E.ESTADO_ID = SG.ESTADO_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_ORIGEM O ON O.ORIGEM_ID = SG.ORIGEM_ID
      LEFT JOIN dbo.PERF_ONS_SAGER_CONDICAO C ON C.CONDICAO_ID = SG.CONDICAO_ID
      WHERE SG.ID = @sagerId;

      SELECT TOP (8)
        N.NOTA AS noteNumber,
        RTRIM(N.TIPO) AS type,
        N.DATA_CRIACAO AS createdAt,
        ISNULL(N.DESCRICAO, '') AS description,
        ISNULL(N.OBJETO_TECNICO, '') AS object,
        ISNULL(N.STATUS_SISTEMA, '') AS status
      FROM dbo.PERF_SAP_NOTAS_MANUT N
      INNER JOIN dbo.ENG_UHE_SAP US ON RTRIM(US.CODIGO_SAP) = RTRIM(N.CENTRO_PLANEJAMENTO)
      WHERE US.UP_COD = @plantId
        AND RTRIM(N.TIPO) IN ('H1', 'H2')
        AND N.DATA_CRIACAO >= DATEADD(DAY, -3, CAST(@started AS date))
        AND N.DATA_CRIACAO <= DATEADD(DAY, 3, CAST(@started AS date))
      ORDER BY ABS(DATEDIFF(DAY, N.DATA_CRIACAO, CAST(@started AS date))), N.NOTA DESC;
    `);

  const sagerContext = ctxRes.recordsets[0]?.[0] || { comments: '', state: '', origin: '', condition: '' };
  const relatedSapNotes = (ctxRes.recordsets[1] || []).map((n) => ({
    noteNumber: String(n.noteNumber),
    type: normalizeText(n.type),
    createdAt: n.createdAt ? new Date(n.createdAt).toISOString().slice(0, 10) : '',
    description: normalizeText(n.description),
    object: normalizeText(n.object),
    status: normalizeText(n.status)
  }));

  const suggestion = suggestFailureClassification({
    sagerComments: sagerContext.comments,
    occurrence: form.item.OCORRENCIA || '',
    origin: sagerContext.origin,
    sapNotes: relatedSapNotes,
    catalogs: form.catalogs
  });

  return {
    ...form,
    sagerContext: {
      comments: normalizeText(sagerContext.comments),
      state: normalizeText(sagerContext.state),
      origin: normalizeText(sagerContext.origin),
      condition: normalizeText(sagerContext.condition)
    },
    relatedSapNotes,
    suggestion
  };
}

module.exports = {
  getFailureAnalysisData,
  getFailureEventDetail,
  parseFilters
};
