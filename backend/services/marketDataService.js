/**
 * Serviço de ingestão automática de dados públicos do ONS (Geração Horária por Usina)
 * e da CCEE (PLD Médio Diário e Mensal por Submercado), sem credenciais.
 *
 * - ONS Open Data S3: `geracao_usina_2_ho/GERACAO_USINA-2_YYYY_MM.parquet`
 * - CCEE Dados Abertos CKAN: `pld_media_diaria` (2021..atual) e `pld_media_mensal` (2001..atual)
 * - Persiste snapshot enxuto em `data/market/market_snapshot.json` (incremental por mês ONS).
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { CTG_BY_CEG } = require('./onsCatalog');

const ONS_GEN_BASE_URL = 'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/geracao_usina_2_ho/';
const CCEE_CKAN_BASE = 'https://dadosabertos.ccee.org.br/api/3/action/package_show?id=';
const DEFAULT_MARKET_DIR = path.resolve(__dirname, '..', '..', 'data', 'market');
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;

// Submercado CCEE padrão de cada UHE CTG (Garibaldi = SUL; demais = SUDESTE)
const SUBMARKET_BY_CEG = Object.freeze({
  'UHE.PH.SC.030415-8.01': 'SUL'
});

let cachedSnapshot = null;
let cachedMtimeMs = 0;

const syncState = {
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  error: null,
  summary: null
};

function getMarketDir() {
  return process.env.MARKET_DATA_DIR
    ? path.resolve(process.env.MARKET_DATA_DIR)
    : DEFAULT_MARKET_DIR;
}

function getSnapshotPath() {
  return path.join(getMarketDir(), 'market_snapshot.json');
}

function getSubmarketForPlant(codCeg, plantAcronym = '') {
  if (codCeg && SUBMARKET_BY_CEG[codCeg]) return SUBMARKET_BY_CEG[codCeg];
  if (String(plantAcronym || '').trim().toUpperCase() === 'GAR') return 'SUL';
  return 'SUDESTE';
}

function normalizeSubmarket(value) {
  const clean = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
  if (clean.includes('SUDESTE') || clean === 'SE' || clean === 'SE/CO') return 'SUDESTE';
  if (clean.includes('SUL') || clean === 'S') return 'SUL';
  if (clean.includes('NORDESTE') || clean === 'NE') return 'NORDESTE';
  if (clean.includes('NORTE') || clean === 'N') return 'NORTE';
  return clean;
}

function parseBrDateToIso(str) {
  const s = String(str || '').trim();
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return null;
}

function parseYmFromRef(str) {
  const s = String(str || '').trim();
  const m = s.match(/^(\d{4})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}`;
  const m2 = s.match(/^(\d{4})-(\d{2})/);
  if (m2) return `${m2[1]}-${m2[2]}`;
  return null;
}

function parseCsvNumber(value) {
  const s = String(value ?? '').trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function fetchBufferWithLimit(url, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'ReliabilityDashboard-MarketSync/1.0' },
      signal: controller.signal
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} ao consultar ${url}`);
      err.httpStatus = res.status;
      throw err;
    }
    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`Arquivo excede o limite permitido (${MAX_DOWNLOAD_BYTES} bytes).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) {
      throw new Error(`Arquivo excede o limite permitido (${MAX_DOWNLOAD_BYTES} bytes).`);
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

function parseCsvLine(line) {
  return String(line || '')
    .split(';')
    .map((col) => col.trim().replace(/^"(.*)"$/, '$1').trim());
}

/** Baixa e consolida PLD Médio Mensal (2016..atual) e Diário (2021..atual) da CCEE. */
async function fetchCceePld(minYear = 2016) {
  const pldMonthly = {};
  const pldDaily = {};
  let latestDailyDate = null;
  let latestMonthlyYm = null;
  let filesProcessed = 0;

  // 1. PLD Médio Mensal
  const monthlyPkgBuf = await fetchBufferWithLimit(`${CCEE_CKAN_BASE}pld_media_mensal`, 30000);
  const monthlyPkg = JSON.parse(monthlyPkgBuf.toString('utf8'));
  const monthlyResources = (monthlyPkg.result?.resources || []).filter((r) => String(r.format || '').toUpperCase() === 'CSV');

  for (const res of monthlyResources) {
    if (!res.url) continue;
    const csvBuf = await fetchBufferWithLimit(res.url, 30000);
    const lines = csvBuf.toString('utf8').split(/\r?\n/);
    if (lines.length < 2) continue;
    const header = parseCsvLine(lines[0].replace(/^\uFEFF/, '')).map((h) => h.toUpperCase());
    const idxMes = header.indexOf('MES_REFERENCIA');
    const idxSub = header.indexOf('SUBMERCADO');
    const idxVal = header.findIndex((h) => h.includes('PLD_MEDIA'));
    if (idxMes < 0 || idxSub < 0 || idxVal < 0) continue;

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = parseCsvLine(line);
      const ym = parseYmFromRef(cols[idxMes]);
      if (!ym || Number(ym.slice(0, 4)) < minYear) continue;
      const sub = normalizeSubmarket(cols[idxSub]);
      if (sub !== 'SUDESTE' && sub !== 'SUL') continue;
      const val = parseCsvNumber(cols[idxVal]);
      if (val === null) continue;
      pldMonthly[`${sub}|${ym}`] = Math.round(val * 100) / 100;
      if (!latestMonthlyYm || ym > latestMonthlyYm) latestMonthlyYm = ym;
    }
    filesProcessed += 1;
  }

  // 2. PLD Médio Diário
  const dailyPkgBuf = await fetchBufferWithLimit(`${CCEE_CKAN_BASE}pld_media_diaria`, 30000);
  const dailyPkg = JSON.parse(dailyPkgBuf.toString('utf8'));
  const dailyResources = (dailyPkg.result?.resources || []).filter((r) => String(r.format || '').toUpperCase() === 'CSV');

  for (const res of dailyResources) {
    if (!res.url) continue;
    const csvBuf = await fetchBufferWithLimit(res.url, 30000);
    const lines = csvBuf.toString('utf8').split(/\r?\n/);
    if (lines.length < 2) continue;
    const header = parseCsvLine(lines[0].replace(/^\uFEFF/, '')).map((h) => h.toUpperCase());
    const idxSub = header.indexOf('SUBMERCADO');
    const idxDia = header.indexOf('DIA');
    const idxVal = header.findIndex((h) => h.includes('PLD_MEDIA'));
    if (idxSub < 0 || idxDia < 0 || idxVal < 0) continue;

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = parseCsvLine(line);
      const iso = parseBrDateToIso(cols[idxDia]);
      if (!iso) continue;
      const sub = normalizeSubmarket(cols[idxSub]);
      if (sub !== 'SUDESTE' && sub !== 'SUL') continue;
      const val = parseCsvNumber(cols[idxVal]);
      if (val === null) continue;
      pldDaily[`${sub}|${iso}`] = Math.round(val * 100) / 100;
      if (!latestDailyDate || iso > latestDailyDate) latestDailyDate = iso;
    }
    filesProcessed += 1;
  }

  return { pldMonthly, pldDaily, latestDailyDate, latestMonthlyYm, filesProcessed };
}

function buildMonthList(monthsBack = 24) {
  const now = new Date();
  const list = [];
  for (let i = monthsBack - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    list.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return list;
}

/** Baixa geração horária do ONS para os meses desejados (reutilizando meses já consolidados no snapshot). */
async function fetchOnsGeneration(existingSnapshot, monthsBack = 24) {
  const [{ parquetReadObjects }, { compressors }] = await Promise.all([
    import('hyparquet'),
    import('hyparquet-compressors')
  ]);

  const genDaily = { ...(existingSnapshot?.onsGeneration?.genDaily || {}) };
  const genMonthly = { ...(existingSnapshot?.onsGeneration?.genMonthly || {}) };
  const syncedMonths = new Set(existingSnapshot?.onsGeneration?.syncedMonths || []);

  const targetMonths = buildMonthList(monthsBack);
  const now = new Date();
  const currentYm = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const prevYm = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

  let downloaded = 0;
  let skippedCached = 0;
  let unavailable = 0;

  for (const ym of targetMonths) {
    // Rebaixa sempre o mês atual e o anterior; meses mais antigos já sincronizados são reaproveitados.
    if (syncedMonths.has(ym) && ym !== currentYm && ym !== prevYm) {
      skippedCached += 1;
      continue;
    }

    const [y, m] = ym.split('-');
    const fileName = `GERACAO_USINA-2_${y}_${m}.parquet`;
    let buf;
    try {
      buf = await fetchBufferWithLimit(`${ONS_GEN_BASE_URL}${fileName}`, 45000);
    } catch (err) {
      if (err.httpStatus === 404) {
        unavailable += 1;
        continue;
      }
      throw err;
    }

    if (buf.length < 8 || buf.subarray(0, 4).toString('ascii') !== 'PAR1') {
      continue;
    }

    const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const rows = await parquetReadObjects({
      file: arrayBuffer,
      compressors,
      columns: ['din_instante', 'ceg', 'val_geracao', 'id_subsistema']
    });

    const dailyAcc = new Map();
    const monthlyAcc = new Map();

    for (const r of rows) {
      const ceg = String(r.ceg || '').trim();
      if (!CTG_BY_CEG.has(ceg)) continue;
      const val = Number(r.val_geracao);
      if (!Number.isFinite(val) || val < 0) continue;

      let isoDate = null;
      if (r.din_instante instanceof Date && !Number.isNaN(r.din_instante.getTime())) {
        isoDate = r.din_instante.toISOString().slice(0, 10);
      } else if (typeof r.din_instante === 'number' || typeof r.din_instante === 'bigint') {
        const d = new Date(Number(r.din_instante));
        if (!Number.isNaN(d.getTime())) isoDate = d.toISOString().slice(0, 10);
      } else if (r.din_instante) {
        isoDate = String(r.din_instante).slice(0, 10);
      }
      if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) continue;

      const dKey = `${ceg}|${isoDate}`;
      const dSlot = dailyAcc.get(dKey) || { sum: 0, count: 0 };
      dSlot.sum += val;
      dSlot.count += 1;
      dailyAcc.set(dKey, dSlot);

      const mKey = `${ceg}|${isoDate.slice(0, 7)}`;
      const mSlot = monthlyAcc.get(mKey) || { sum: 0, count: 0, sub: normalizeSubmarket(r.id_subsistema) };
      mSlot.sum += val;
      mSlot.count += 1;
      monthlyAcc.set(mKey, mSlot);
    }

    for (const [k, v] of dailyAcc.entries()) {
      genDaily[k] = Math.round((v.sum / v.count) * 100) / 100;
    }
    for (const [k, v] of monthlyAcc.entries()) {
      genMonthly[k] = {
        avgMw: Math.round((v.sum / v.count) * 100) / 100,
        hours: v.count,
        submarket: v.sub || 'SUDESTE'
      };
    }

    if (monthlyAcc.size > 0) {
      syncedMonths.add(ym);
      downloaded += 1;
    }
  }

  const orderedMonths = [...syncedMonths].sort();
  return {
    genDaily,
    genMonthly,
    syncedMonths: orderedMonths,
    latestMonth: orderedMonths[orderedMonths.length - 1] || null,
    downloaded,
    skippedCached,
    unavailable
  };
}

/** Carrega o snapshot local (em memória com verificação de mtime) sem bloquear por rede. */
async function getMarketSnapshot() {
  const snapPath = getSnapshotPath();
  try {
    const st = await fsp.stat(snapPath);
    if (cachedSnapshot && cachedMtimeMs === st.mtimeMs) {
      return cachedSnapshot;
    }
    const raw = await fsp.readFile(snapPath, 'utf8');
    cachedSnapshot = JSON.parse(raw);
    cachedMtimeMs = st.mtimeMs;
    return cachedSnapshot;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Executa sincronização completa de CCEE PLD + ONS Geração Horária e salva snapshot atômico. */
async function syncMarketData({ monthsBack = 24 } = {}) {
  if (syncState.status === 'running') {
    throw Object.assign(new Error('Sincronização ONS/CCEE já está em andamento.'), { statusCode: 409 });
  }
  syncState.status = 'running';
  syncState.startedAt = new Date().toISOString();
  syncState.finishedAt = null;
  syncState.error = null;

  try {
    const existing = await getMarketSnapshot().catch(() => null);
    const [ccee, onsGen] = await Promise.all([
      fetchCceePld(2016),
      fetchOnsGeneration(existing, monthsBack)
    ]);

    const snapshot = {
      updatedAt: new Date().toISOString(),
      cceePld: {
        latestDailyDate: ccee.latestDailyDate,
        latestMonthlyYm: ccee.latestMonthlyYm,
        pldDaily: ccee.pldDaily,
        pldMonthly: ccee.pldMonthly
      },
      onsGeneration: {
        latestMonth: onsGen.latestMonth,
        syncedMonths: onsGen.syncedMonths,
        genDaily: onsGen.genDaily,
        genMonthly: onsGen.genMonthly
      }
    };

    const dest = getSnapshotPath();
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
    await fsp.rename(tmp, dest);

    cachedSnapshot = snapshot;
    const st = await fsp.stat(dest);
    cachedMtimeMs = st.mtimeMs;

    syncState.status = 'success';
    syncState.finishedAt = new Date().toISOString();
    syncState.summary = {
      cceeLatestDailyDate: ccee.latestDailyDate,
      cceeLatestMonthlyYm: ccee.latestMonthlyYm,
      cceeFilesProcessed: ccee.filesProcessed,
      onsLatestMonth: onsGen.latestMonth,
      onsMonthsSynced: onsGen.syncedMonths.length,
      onsMonthsDownloaded: onsGen.downloaded,
      onsMonthsCached: onsGen.skippedCached
    };
    return syncState.summary;
  } catch (err) {
    syncState.status = 'error';
    syncState.finishedAt = new Date().toISOString();
    syncState.error = err.message;
    throw err;
  }
}

function getMarketSyncStatus() {
  return { ...syncState };
}

/**
 * Calcula fator de despacho real (ONS) e PLD (CCEE) para uma ocorrência específica.
 * Retorna energia nominal, energia ajustada pelo despacho real e impacto financeiro estimado (R$).
 */
function evaluateEventMarketImpact(snapshot, { codCeg, plantAcronym, plantPowerMw, unitPowerMw, durationHours, startedIso }) {
  const nominalMwh = (Number(unitPowerMw) || 0) * (Number(durationHours) || 0);
  if (!snapshot || !startedIso || nominalMwh <= 0) {
    return {
      nominalMwh,
      dispatchedMwh: nominalMwh,
      dispatchFactor: null,
      dispatchSource: 'nominal',
      pldBrlMwh: null,
      pldSource: null,
      financialImpactBrl: null
    };
  }

  const dayIso = String(startedIso).slice(0, 10);
  const ym = dayIso.slice(0, 7);
  const submarket = getSubmarketForPlant(codCeg, plantAcronym);

  // 1. Fator de despacho ONS (diário → mensal → nominal)
  let dispatchFactor = null;
  let dispatchSource = 'nominal';
  if (codCeg && Number(plantPowerMw) > 0) {
    const dailyMw = snapshot.onsGeneration?.genDaily?.[`${codCeg}|${dayIso}`];
    if (dailyMw !== undefined && dailyMw !== null) {
      dispatchFactor = Math.min(1, Math.max(0.05, Number(dailyMw) / Number(plantPowerMw)));
      dispatchSource = 'ons_diario';
    } else {
      const monthly = snapshot.onsGeneration?.genMonthly?.[`${codCeg}|${ym}`];
      if (monthly?.avgMw !== undefined && monthly?.avgMw !== null) {
        dispatchFactor = Math.min(1, Math.max(0.05, Number(monthly.avgMw) / Number(plantPowerMw)));
        dispatchSource = 'ons_mensal';
      }
    }
  }

  const dispatchedMwh = dispatchFactor !== null ? nominalMwh * dispatchFactor : nominalMwh;

  // 2. PLD CCEE (diário → mensal)
  let pldBrlMwh = null;
  let pldSource = null;
  const dailyPld = snapshot.cceePld?.pldDaily?.[`${submarket}|${dayIso}`];
  if (dailyPld !== undefined && dailyPld !== null) {
    pldBrlMwh = Number(dailyPld);
    pldSource = 'ccee_diario';
  } else {
    const monthlyPld = snapshot.cceePld?.pldMonthly?.[`${submarket}|${ym}`];
    if (monthlyPld !== undefined && monthlyPld !== null) {
      pldBrlMwh = Number(monthlyPld);
      pldSource = 'ccee_mensal';
    }
  }

  const financialImpactBrl = pldBrlMwh !== null ? dispatchedMwh * pldBrlMwh : null;

  return {
    nominalMwh,
    dispatchedMwh,
    dispatchFactor,
    dispatchSource,
    pldBrlMwh,
    pldSource,
    financialImpactBrl
  };
}

module.exports = {
  getMarketSnapshot,
  syncMarketData,
  getMarketSyncStatus,
  evaluateEventMarketImpact,
  getSubmarketForPlant
};
