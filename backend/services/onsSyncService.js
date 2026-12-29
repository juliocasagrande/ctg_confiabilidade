/**
 * Serviço de ingestão, cálculo regulatório ONS (RO-AO.BR.04 Rev. 47) e agendamento automático.
 *
 * - Lê os Parquets oficiais do ONS (parâmetros 2020..atual, capacidade e taxas) e referências MME
 *   usando Node.js puro (hyparquet + hyparquet-compressors), sem depender de Python/DuckDB.
 * - Reproduz integralmente os cálculos de disponibilidade_ctg (01_fontes.sql, 02_calculo.sql,
 *   04_produtos.sql e projecao_sin.py): janela móvel de 60 meses ponderada por potência, versão
 *   mais recente por UG/mês, deduplicação, fechamento 0,01h, ressalva Ilha Solteira mai/2021,
 *   conciliação ONS e projeção SIN 2028 por 5 faixas.
 * - Atualiza periodicamente os dados do ONS (ONS_AUTO_UPDATE_HOURS, padrão 24h; 0 desativa).
 * - Preserva o banco de produção por padrão (escrita SQL só com ONS_SYNC_WRITE_SQL=true).
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const {
  CTG_USINAS_ONS,
  CTG_BY_CEG,
  RESSALVA_MAP,
  FAIXAS_META,
  VALIDACAO_2022_ANEXO_I,
  UGS_AUXILIARES_LIMITE_MW,
  CEG_HENRY_BORDEN,
  CEG_ITAIPU,
  CEG_BELO_MONTE,
  URL_REFERENCIA_MME
} = require('./onsCatalog');
const { clearAllCaches } = require('./readCache');

const ONS_BASE_URL = 'https://ons-aws-prod-opendata.s3.amazonaws.com/dataset/';
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', '..', 'data', 'ons');
const VALID_INPUTS = new Set(['HDF', 'HEDF', 'HDP', 'HEDP', 'HP', 'HS', 'HRD', 'HDCE']);
const MAX_PARQUET_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const DATASET_STAT_THROTTLE_MS = 5000;

let cachedDataset = null;
let cachedMtime = 0;
let cachedStatCheckedAt = 0;
let cachedSnapPath = '';
const inFlightDatasetLoads = new Map();
let activeSync = null;
let autoUpdateTimer = null;
const jobState = {
  id: null,
  action: null,
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  error: null,
  logs: [],
  summary: null,
  lastCheckedAt: null,
  lastSuccessfulSyncAt: null
};

function getDataDir() {
  return process.env.ONS_DATA_DIR
    ? path.resolve(process.env.ONS_DATA_DIR)
    : DEFAULT_DATA_DIR;
}

function appendLog(line) {
  const entry = `[${new Date().toISOString()}] ${line}`;
  jobState.logs.push(entry);
  if (jobState.logs.length > 400) jobState.logs = jobState.logs.slice(-400);
}

function getSyncStatePath() {
  return path.join(getDataDir(), 'ons_sync_state.json');
}

async function persistSyncState() {
  const dest = getSyncStatePath();
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(jobState), 'utf8');
  await fsp.rename(tmp, dest);
}

function restoreSyncState() {
  try {
    const saved = JSON.parse(fs.readFileSync(getSyncStatePath(), 'utf8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
    for (const key of Object.keys(jobState)) {
      if (Object.hasOwn(saved, key)) jobState[key] = saved[key];
    }
    if (!Array.isArray(jobState.logs)) jobState.logs = [];
    if (activeSync || jobState.status === 'running') {
      jobState.status = 'error';
      jobState.error = 'Sincronização interrompida pelo reinício do serviço.';
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Falha ao ler estado ONS:', error.message);
  }
}

function getSyncStatus() {
  return {
    ...jobState,
    logs: [...jobState.logs],
    dataDir: getDataDir(),
    autoUpdateHours: Number(process.env.ONS_AUTO_UPDATE_HOURS ?? 24),
    writeSqlEnabled: String(process.env.ONS_SYNC_WRITE_SQL || 'false').toLowerCase() === 'true'
  };
}

function moveMonth(ym, offset) {
  const [y, m] = String(ym).slice(0, 7).split('-').map(Number);
  const total = y * 12 + (m - 1) + offset;
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

function monthHours(ym) {
  const [y, m] = String(ym).slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate() * 24;
}

function toIsoDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    // Parquet DATE (days since epoch) vs timestamp ms
    const ms = Math.abs(n) < 100000 ? n * 86400000 : n;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const ym = str.match(/^(\d{4})-(\d{2})$/);
  if (ym) return `${ym[1]}-${ym[2]}-01`;
  const mmyyyy = str.match(/^(\d{2})\/(\d{4})$/);
  if (mmyyyy) return `${mmyyyy[2]}-${mmyyyy[1]}-01`;
  const ddmmyyyy = str.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
  return null;
}

function toMonthIso(datPeriodo, dinParametro) {
  const p = toIsoDate(datPeriodo);
  if (p) return `${p.slice(0, 7)}-01`;
  const d = toIsoDate(dinParametro);
  if (d) return `${d.slice(0, 7)}-01`;
  return null;
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Lê um arquivo Parquet em objetos JS usando hyparquet + compressores (ZSTD/Snappy/GZIP). */
async function readParquetObjects(filePath, columns = undefined) {
  const [{ parquetReadObjects, parquetMetadataAsync }, { compressors }] = await Promise.all([
    import('hyparquet'),
    import('hyparquet-compressors')
  ]);
  const buf = await fsp.readFile(filePath);
  const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  let effectiveColumns = columns;
  if (Array.isArray(columns) && columns.length) {
    const metadata = await parquetMetadataAsync(arrayBuffer);
    const available = new Set(metadata.schema.map((s) => s.name));
    effectiveColumns = columns.filter((col) => available.has(col));
  }
  return parquetReadObjects({
    file: arrayBuffer,
    compressors,
    ...(effectiveColumns ? { columns: effectiveColumns } : {})
  });
}

// O FID clássico concilia a versão do conjunto completo. A análise estocástica
// usa a última versão de cada insumo, inclusive quando as versões divergem.
async function readStochasticOnsHours(dataDir = getDataDir()) {
  const directory = path.join(dataDir, 'parametros');
  const files = (await fsp.readdir(directory))
    .filter((name) => /^TAXA_TEIF_TEIP_PARAM_\d{4}\.parquet$/i.test(name))
    .sort();
  const units = new Map();
  for (const file of files) {
    const rows = await readParquetObjects(path.join(directory, file), [
      'cod_ceg', 'nom_unidadegeradora', 'dat_periodo', 'din_parametro',
      'nom_tpinsumo', 'val_parametro', 'num_versao'
    ]);
    for (const row of rows) {
      const ceg = String(row.cod_ceg || '').trim();
      const ug = Number(String(row.nom_unidadegeradora || '').trim().match(/(\d+)\s+[A-Z]{2}$/)?.[1]);
      const data = toMonthIso(row.dat_periodo, row.din_parametro);
      const field = String(row.nom_tpinsumo || '').trim().toUpperCase();
      const version = toFiniteNumber(row.num_versao);
      if (!CTG_BY_CEG.has(ceg) || !ug || !data || !VALID_INPUTS.has(field) || version === null) continue;
      const key = `${ceg}|${ug}|${data}`;
      if (!units.has(key)) {
        const hours = Object.fromEntries([...VALID_INPUTS].map((input) => [input, 0]));
        units.set(key, { row: { cod_ceg: ceg, ug, data, ...hours }, versions: {} });
      }
      const unit = units.get(key);
      if (version < (unit.versions[field] ?? -Infinity)) continue;
      unit.versions[field] = version;
      unit.row[field] = Math.max(0, toFiniteNumber(row.val_parametro) ?? 0);
    }
  }
  return [...units.values()].map(({ row }) => row).filter(({ HP }) => HP > 0);
}

/** Baixa um arquivo Parquet validando assinatura mágica PAR1, redirects e limite de tamanho. */
async function downloadParquet(resourcePath, destPath) {
  const url = ONS_BASE_URL + resourcePath;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'ReliabilityDashboard-ONS-Sync/1.0' },
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status} ao baixar ${resourcePath}`);
      err.httpStatus = response.status;
      throw err;
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_PARQUET_DOWNLOAD_BYTES) {
      throw new Error(`${path.basename(destPath)}: arquivo excede o limite de download permitido.`);
    }
    const chunks = [];
    let totalBytes = 0;
    if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
      for await (const chunk of response.body) {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_PARQUET_DOWNLOAD_BYTES) {
          controller.abort();
          throw new Error(`${path.basename(destPath)}: arquivo excede o limite de download permitido.`);
        }
        chunks.push(Buffer.from(chunk));
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > MAX_PARQUET_DOWNLOAD_BYTES) {
        throw new Error(`${path.basename(destPath)}: arquivo excede o limite de download permitido.`);
      }
      chunks.push(buf);
    }
    const buffer = Buffer.concat(chunks);
    if (buffer.length < 8
      || buffer.subarray(0, 4).toString('ascii') !== 'PAR1'
      || buffer.subarray(buffer.length - 4).toString('ascii') !== 'PAR1') {
      throw new Error(`${path.basename(destPath)}: resposta não é um Parquet válido.`);
    }
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmpPath, buffer);
    await fsp.rename(tmpPath, destPath);
    appendLog(`OK: ${path.basename(destPath)} (${buffer.length} bytes)`);
  } finally {
    clearTimeout(timeout);
  }
}

/** Valida faixa de anos permitida para sincronização ONS. */
function normalizeYearRange(yearStart, yearEnd) {
  const currentYear = new Date().getFullYear();
  const minYear = 2015;
  const maxYear = currentYear + 1;
  const start = Number(yearStart);
  const end = Number(yearEnd);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < minYear || end > maxYear || end < start) {
    throw Object.assign(new Error(`Intervalo de anos inválido (permitido entre ${minYear} e ${maxYear}).`), { statusCode: 400 });
  }
  return { start, end };
}

/** Atualiza todos os arquivos públicos do ONS (parâmetros 2020..atual, cadastro e taxas). */
async function downloadOnsFiles(dataDir, yearStart = 2020, yearEnd = new Date().getFullYear()) {
  const { start, end } = normalizeYearRange(yearStart, yearEnd);
  const currentYear = new Date().getFullYear();
  for (let year = start; year <= end; year += 1) {
    const name = `TAXA_TEIF_TEIP_PARAM_${year}.parquet`;
    try {
      await downloadParquet(
        `taxa_teif_teip_parametro/${name}`,
        path.join(dataDir, 'parametros', name)
      );
    } catch (error) {
      if (error.httpStatus === 404 && year >= currentYear) {
        appendLog(`Aviso: ${name} ainda não publicado pelo ONS (HTTP 404); mantendo anos disponíveis.`);
        continue;
      }
      throw error;
    }
  }
  await downloadParquet(
    'capacidade-geracao/CAPACIDADE_GERACAO.parquet',
    path.join(dataDir, 'cadastro', 'CAPACIDADE_GERACAO.parquet')
  );
  await downloadParquet(
    'taxa_teif_teip/TAXA_TEIF_TEIP.parquet',
    path.join(dataDir, 'taxas', 'TAXA_TEIF_TEIP.parquet')
  );
}

/**
 * Calcula todos os indicadores regulatórios CTG (mensal, 60m, conciliação, auditorias)
 * e o universo SIN 2028 diretamente a partir dos Parquets locais.
 */
async function computeOnsDatasetFromParquets(dataDir = getDataDir()) {
  const paramDir = path.join(dataDir, 'parametros');
  const capPath = path.join(dataDir, 'cadastro', 'CAPACIDADE_GERACAO.parquet');
  const taxPath = path.join(dataDir, 'taxas', 'TAXA_TEIF_TEIP.parquet');
  const refPath = path.join(dataDir, 'mme', 'REFERENCIAS_FID.parquet');

  const [hasCap, hasTax, hasRef] = await Promise.all([
    fsp.access(capPath).then(() => true, () => false),
    fsp.access(taxPath).then(() => true, () => false),
    fsp.access(refPath).then(() => true, () => false)
  ]);
  if (!hasCap || !hasTax || !hasRef) {
    throw new Error('Base ONS/MME incompleta. Execute a sincronização ONS.');
  }
  const paramFiles = await fsp.readdir(paramDir)
    .then((files) => files
      .filter((f) => /^TAXA_TEIF_TEIP_PARAM_\d{4}\.parquet$/i.test(f))
      .sort()
      .map((f) => path.join(paramDir, f)))
    .catch(() => []);
  if (!paramFiles.length) {
    throw new Error('Nenhum arquivo TAXA_TEIF_TEIP_PARAM_*.parquet encontrado.');
  }

  // 1. Referências oficiais MME (Portaria 709/2022)
  const refRowsRaw = await readParquetObjects(refPath);
  const referenciasByCeg = new Map();
  for (const r of refRowsRaw) {
    const ceg = String(r.cod_ceg || '').trim();
    const meta = CTG_BY_CEG.get(ceg);
    if (!meta) continue;
    referenciasByCeg.set(ceg, {
      cod_ceg: ceg,
      sigla: meta.sigla,
      usina: meta.usina,
      polo: meta.polo,
      faixa: meta.faixa,
      quantidade_ugs_escopo: meta.quantidade_ugs_escopo,
      teif_referencia: toFiniteNumber(r.teif_referencia),
      ip_referencia: toFiniteNumber(r.ip_referencia),
      id_referencia: toFiniteNumber(r.id_referencia),
      inicio_vigencia: toIsoDate(r.inicio_vigencia),
      fonte_url: String(r.fonte_url || URL_REFERENCIA_MME),
      consulta_utc: r.consulta_utc ? String(r.consulta_utc) : null
    });
  }
  if (referenciasByCeg.size !== CTG_USINAS_ONS.length) {
    throw new Error(`Referências FID incompletas: encontradas ${referenciasByCeg.size} de ${CTG_USINAS_ONS.length} UHEs CTG.`);
  }

  // 2. Cadastro de capacidade (CAPACIDADE_GERACAO.parquet) — CTG + SIN
  const capRows = await readParquetObjects(capPath, [
    'ceg', 'nom_usina', 'nom_tipousina', 'cod_equipamento', 'nom_unidadegeradora',
    'num_unidadegeradora', 'val_potenciaefetiva', 'nom_agenteproprietario',
    'nom_agenteoperador', 'dat_entradaoperacao', 'dat_desativacao'
  ]);

  const cadastroUgsCtg = [];
  const dimUgsCtg = [];
  const capUgsSin = [];

  for (const c of capRows) {
    const ceg = String(c.ceg || '').trim();
    const pot = toFiniteNumber(c.val_potenciaefetiva);
    const datOp = toIsoDate(c.dat_entradaoperacao);
    const datDesat = toIsoDate(c.dat_desativacao);
    const tipoUsina = String(c.nom_tipousina || '').trim().toUpperCase();
    const nomUsina = String(c.nom_usina || '').trim();
    const nomUg = String(c.nom_unidadegeradora || '').trim();

    // CTG
    const meta = CTG_BY_CEG.get(ceg);
    if (meta) {
      const numeroUg = Number.parseInt(String(c.num_unidadegeradora || '').trim(), 10);
      if (Number.isInteger(numeroUg)) {
        const entry = {
          cod_ceg: ceg,
          usina: meta.usina,
          quantidade_ugs_escopo: meta.quantidade_ugs_escopo,
          cod_equipamento: String(c.cod_equipamento || '').trim(),
          unidade: nomUg,
          numero_ug: numeroUg,
          ug: numeroUg,
          potencia_mw: pot,
          proprietario: String(c.nom_agenteproprietario || '').trim(),
          operador: String(c.nom_agenteoperador || '').trim(),
          entrada_comercial: datOp,
          desativacao: datDesat
        };
        cadastroUgsCtg.push(entry);
        if (numeroUg >= 1 && numeroUg <= meta.quantidade_ugs_escopo) {
          dimUgsCtg.push(entry);
        }
      }
    }

    // SIN hidrelétrico ativo
    if (tipoUsina.includes('HIDR') && !datDesat && pot !== null && pot > 0 && ceg) {
      const auxLim = UGS_AUXILIARES_LIMITE_MW[ceg];
      if (auxLim !== undefined && pot < auxLim) continue;
      const faixaUg = pot <= 29 ? 1 : pot <= 59 ? 2 : pot <= 199 ? 3 : pot <= 499 ? 4 : pot <= 1300 ? 5 : 0;
      capUgsSin.push({ cod_ceg: ceg, nom_cap: nomUsina, nom_ug: nomUg, pot, dat_op: datOp, faixa_ug: faixaUg });
    }
  }

  dimUgsCtg.sort((a, b) => a.cod_ceg.localeCompare(b.cod_ceg) || a.numero_ug - b.numero_ug);

  // 3. Parâmetros mensais ONS (TAXA_TEIF_TEIP_PARAM_*.parquet)
  // Regra: versão mais recente por (cod_ceg, numero_ug, mes), deduplicando idênticos e sinalizando conflitos.
  const maxVersionByUgMes = new Map();
  const rawCtgParams = [];
  let minMes = null;
  let maxMes = null;

  for (const file of paramFiles) {
    const rows = await readParquetObjects(file, [
      'cod_ceg', 'nom_unidadegeradora', 'dat_periodo', 'din_parametro',
      'nom_tpinsumo', 'val_parametro', 'num_versao'
    ]);
    for (const p of rows) {
      const ceg = String(p.cod_ceg || '').trim();
      if (!CTG_BY_CEG.has(ceg)) continue;
      const unidadeOrig = String(p.nom_unidadegeradora || '').trim();
      const ugMatch = unidadeOrig.match(/([0-9]+) [A-Z]{2}$/);
      const numeroUg = ugMatch ? Number(ugMatch[1]) : null;
      const mes = toMonthIso(p.dat_periodo, p.din_parametro);
      const insumo = String(p.nom_tpinsumo || '').trim().toUpperCase();
      const valor = toFiniteNumber(p.val_parametro);
      const versao = toFiniteNumber(p.num_versao);
      if (!mes || numeroUg === null || versao === null) continue;

      if (!minMes || mes < minMes) minMes = mes;
      if (!maxMes || mes > maxMes) maxMes = mes;

      const ugMesKey = `${ceg}|${numeroUg}|${mes}`;
      const prevVer = maxVersionByUgMes.get(ugMesKey);
      if (prevVer === undefined || versao > prevVer) {
        maxVersionByUgMes.set(ugMesKey, versao);
      }
      rawCtgParams.push({ ceg, numeroUg, mes, insumo, valor, versao, ugMesKey });
    }
  }

  // Agrupa na versão máxima por (cod_ceg, numero_ug, mes, insumo)
  const pivotedByUgMes = new Map();
  for (const p of rawCtgParams) {
    if (p.versao !== maxVersionByUgMes.get(p.ugMesKey)) continue;
    if (!pivotedByUgMes.has(p.ugMesKey)) {
      pivotedByUgMes.set(p.ugMesKey, {
        versao: p.versao,
        insumos: new Map()
      });
    }
    const slot = pivotedByUgMes.get(p.ugMesKey);
    if (!slot.insumos.has(p.insumo)) {
      slot.insumos.set(p.insumo, { valor: p.valor, conflito: p.valor === null });
    } else {
      const existing = slot.insumos.get(p.insumo);
      if (p.valor === null || existing.valor !== p.valor) {
        existing.conflito = true;
      }
    }
  }

  // Calendário contínuo (minMes - 59m até maxMes)
  const startCalYm = moveMonth(minMes.slice(0, 7), -59);
  const endCalYm = maxMes.slice(0, 7);
  const calendario = [];
  for (let ym = startCalYm; ym <= endCalYm; ym = moveMonth(ym, 1)) {
    calendario.push(`${ym}-01`);
  }

  // 4. Parcelas por UG/mês (02_calculo.sql)
  const horasUgMensalCtg = [];
  const auditoriaFechamento = [];
  const usinaMesMap = new Map();
  const minMesYm = minMes.slice(0, 7);

  for (const u of dimUgsCtg) {
    for (const mes of calendario) {
      const ym = mes.slice(0, 7);
      const horasCal = monthHours(ym);
      const pot = u.potencia_mw;
      const key = `${u.cod_ceg}|${u.numero_ug}|${mes}`;
      const h = pivotedByUgMes.get(key);

      let versao = null;
      let hdf = null;
      let hedf = null;
      let hdp = null;
      let hedp = null;
      let hp = null;
      let hs = null;
      let hrd = null;
      let hdce = null;
      let qtdInsumos = null;
      let parametrosValidos = false;

      if (h) {
        versao = h.versao;
        qtdInsumos = h.insumos.size;
        const getVal = (k) => h.insumos.get(k)?.valor ?? null;
        hdf = getVal('HDF');
        hedf = getVal('HEDF');
        hdp = getVal('HDP');
        hedp = getVal('HEDP');
        hp = getVal('HP');
        hs = getVal('HS');
        hrd = getVal('HRD');
        hdce = getVal('HDCE');
        parametrosValidos = qtdInsumos === 8
          && [...h.insumos.entries()].every(([k, v]) =>
            VALID_INPUTS.has(k) && !v.conflito && v.valor !== null && Number.isFinite(v.valor) && v.valor >= 0
          );
      }

      const somaHoras = (hdf !== null && hedf !== null && hdp !== null && hedp !== null && hs !== null && hrd !== null && hdce !== null)
        ? hdf + hedf + hdp + hedp + hs + hrd + hdce
        : null;
      const saldoHoras = (hp !== null && somaHoras !== null) ? hp - somaHoras : null;

      // Ressalva auditada Ilha Solteira mai/2021 (exige igualdade exata dos 8 insumos e versão)
      const ressalva = RESSALVA_MAP.get(`${u.cod_ceg}|${mes}|${u.numero_ug}`);
      const ressalvaFechamento = Boolean(
        ressalva
        && parametrosValidos
        && hp > 0
        && hp <= horasCal + 0.01
        && versao === ressalva.versao
        && hp === ressalva.hp
        && Math.abs(hdf - ressalva.hdf) < 1e-8
        && Math.abs(hdp - ressalva.hdp) < 1e-8
        && Math.abs(hs - ressalva.hs) < 1e-8
        && hedf === 0 && hedp === 0 && hrd === 0 && hdce === 0
      );

      const horasValidas = Boolean(
        parametrosValidos
        && hp > 0
        && hp <= horasCal + 0.01
        && saldoHoras !== null
        && Math.abs(saldoHoras) <= 0.01
      );

      const valido = Boolean(pot > 0 && Number.isFinite(pot) && (horasValidas || ressalvaFechamento));
      const numTeifa = valido ? pot * (hdf + hedf) : 0;
      const denTeifa = valido ? pot * (hdf + hedf + hs + hdce + hrd) : 0;
      const numTeip = valido ? pot * (hdp + hedp) : 0;
      const denTeip = valido ? pot * hp : 0;

      const uMesKey = `${u.cod_ceg}|${mes}`;
      if (!usinaMesMap.has(uMesKey)) {
        usinaMesMap.set(uMesKey, {
          cod_ceg: u.cod_ceg,
          usina: u.usina,
          mes,
          quantidade_ugs_escopo: u.quantidade_ugs_escopo,
          ugs_cadastradas: 0,
          ugs_validas: 0,
          ugs_com_ressalva: 0,
          numerador_teifa: 0,
          denominador_teifa: 0,
          numerador_teip: 0,
          denominador_teip: 0
        });
      }
      const um = usinaMesMap.get(uMesKey);
      um.ugs_cadastradas += 1;
      if (valido) {
        um.ugs_validas += 1;
        if (ressalvaFechamento) um.ugs_com_ressalva += 1;
        um.numerador_teifa += numTeifa;
        um.denominador_teifa += denTeifa;
        um.numerador_teip += numTeip;
        um.denominador_teip += denTeip;
      }

      if (ym >= minMesYm) {
        horasUgMensalCtg.push({
          data: mes,
          cod_ceg: u.cod_ceg,
          nome_usina: u.usina,
          ug: u.numero_ug,
          nome_ug: u.unidade,
          potencia_ug_mw: pot,
          HDP: hdp,
          HDF: hdf,
          HEDP: hedp,
          HEDF: hedf,
          HS: hs,
          HRD: hrd,
          HDCE: hdce,
          HP: hp,
          versao,
          fonte_potencia: 'CADASTRO_ATUAL_ONS',
          parametros_validos: parametrosValidos,
          horas_validas: horasValidas,
          usa_referencia: false,
          valido,
          saldo_horas: saldoHoras,
          ressalva_fechamento: ressalvaFechamento,
          motivo_ressalva: ressalvaFechamento ? ressalva.motivo : null,
          fonte_ressalva: ressalvaFechamento ? ressalva.fonte_url : null
        });
      }

      if (qtdInsumos !== null && !horasValidas) {
        auditoriaFechamento.push({
          cod_ceg: u.cod_ceg,
          usina: u.usina,
          numero_ug: u.numero_ug,
          mes,
          versao,
          hp,
          soma_horas: somaHoras,
          saldo_horas: saldoHoras,
          parametros_validos: parametrosValidos,
          horas_validas: horasValidas,
          ressalva_fechamento: ressalvaFechamento,
          valido,
          motivo_ressalva: ressalvaFechamento ? ressalva.motivo : null,
          fonte_ressalva: ressalvaFechamento ? ressalva.fonte_url : null
        });
      }
    }
  }

  // 5. Taxas mensais e janela móvel de 60 meses por usina
  const taxasMensaisCtg = [];
  const indicadoresCtg = [];

  for (const meta of CTG_USINAS_ONS) {
    const ref = referenciasByCeg.get(meta.cod_ceg);
    const serieUsina = calendario.map((mes) => {
      const um = usinaMesMap.get(`${meta.cod_ceg}|${mes}`);
      const mesValido = um && um.ugs_cadastradas === meta.quantidade_ugs_escopo && um.ugs_validas === meta.quantidade_ugs_escopo;
      return {
        ...um,
        mes_valido: Boolean(mesValido)
      };
    });

    for (let idx = 0; idx < serieUsina.length; idx += 1) {
      const cur = serieUsina[idx];
      const ym = cur.mes.slice(0, 7);
      if (ym < minMesYm) continue;

      const teifaMes = cur.mes_valido && cur.denominador_teifa > 0 ? cur.numerador_teifa / cur.denominador_teifa : null;
      const teipMes = cur.mes_valido && cur.denominador_teip > 0 ? cur.numerador_teip / cur.denominador_teip : null;
      taxasMensaisCtg.push({
        cod_ceg: cur.cod_ceg,
        usina: cur.usina,
        mes: cur.mes,
        mes_valido: cur.mes_valido,
        numerador_teifa: cur.numerador_teifa,
        denominador_teifa: cur.denominador_teifa,
        numerador_teip: cur.numerador_teip,
        denominador_teip: cur.denominador_teip,
        teifa: teifaMes,
        teip: teipMes,
        teifa_pct: teifaMes === null ? null : teifaMes * 100,
        teip_pct: teipMes === null ? null : teipMes * 100
      });

      const startIdx = Math.max(0, idx - 59);
      let mesesValidos = 0;
      let mesesComRessalva = 0;
      let nf = 0;
      let df = 0;
      let np = 0;
      let dp = 0;
      for (let j = startIdx; j <= idx; j += 1) {
        const w = serieUsina[j];
        if (w.mes_valido) {
          mesesValidos += 1;
          if (w.ugs_com_ressalva > 0) mesesComRessalva += 1;
        }
        nf += w.numerador_teifa;
        df += w.denominador_teifa;
        np += w.numerador_teip;
        dp += w.denominador_teip;
      }

      const janelaCompleta = mesesValidos === 60;
      const teifa = janelaCompleta && df > 0 ? nf / df : null;
      const teip = janelaCompleta && dp > 0 ? np / dp : null;
      const mesRefContabil = `${moveMonth(ym, 1)}-01`;
      const refVigente = ref && (!ref.inicio_vigencia || mesRefContabil >= ref.inicio_vigencia) ? ref : null;
      const idVerif = teifa !== null && teip !== null ? (1 - teifa) * (1 - teip) : null;
      const idRef = refVigente ? refVigente.id_referencia : null;
      const fidBruto = idVerif !== null && idRef ? idVerif / idRef : null;
      const fidMra = fidBruto !== null ? Math.min(1.0, fidBruto) : null;

      indicadoresCtg.push({
        cod_ceg: cur.cod_ceg,
        usina: cur.usina,
        mes_fim_historico: cur.mes,
        mes_inicio_historico: `${moveMonth(ym, -59)}-01`,
        mes_referencia_contabil: mesRefContabil,
        meses_validos: mesesValidos,
        meses_com_ressalva: mesesComRessalva,
        janela_completa: janelaCompleta,
        teifa,
        teip,
        teifa_pct: teifa === null ? null : teifa * 100,
        teip_pct: teip === null ? null : teip * 100,
        id_verificado: idVerif,
        id_verificado_pct: idVerif === null ? null : idVerif * 100,
        teif_referencia: refVigente?.teif_referencia ?? null,
        ip_referencia: refVigente?.ip_referencia ?? null,
        id_referencia: idRef,
        fid_bruto: fidBruto,
        fid_mra: fidMra
      });
    }
  }

  // 6. Taxas publicadas ONS (TAXA_TEIF_TEIP.parquet) — Conciliação CTG + Projeção SIN 2028
  const taxRows = await readParquetObjects(taxPath, [
    'cod_ceg', 'nom_usina', 'tip_usina', 'din_mes', 'nom_taxa', 'val_taxa', 'num_versao', 'din_calculo'
  ]);

  const ctgTaxLatest = new Map();
  const sinTaxLatest = new Map();
  const sinHidroPlantNames = new Map();

  for (const o of taxRows) {
    const ceg = String(o.cod_ceg || '').trim();
    const nomUsina = String(o.nom_usina || '').trim();
    const tipUsina = String(o.tip_usina || '').trim().toUpperCase();
    const mesOns = toIsoDate(o.din_mes);
    const taxa = String(o.nom_taxa || '').trim().toUpperCase();
    const valTaxa = toFiniteNumber(o.val_taxa);
    const numVersao = toFiniteNumber(o.num_versao) ?? 0;
    const dinCalc = String(o.din_calculo || '');
    if (!mesOns || !taxa) continue;

    if (CTG_BY_CEG.has(ceg)) {
      const k = `${ceg}|${mesOns}|${taxa}`;
      const prev = ctgTaxLatest.get(k);
      if (!prev || numVersao > prev.numVersao || (numVersao === prev.numVersao && dinCalc > prev.dinCalc)) {
        ctgTaxLatest.set(k, { valTaxa, numVersao, dinCalc });
      }
    }

    if (tipUsina.includes('HIDR')) {
      const nameKey = `${nomUsina.toUpperCase()}|${ceg}`;
      if (!sinHidroPlantNames.has(nameKey)) {
        sinHidroPlantNames.set(nameKey, { nom_ons: nomUsina, cod_ceg: ceg });
      }
      const sk = `${mesOns}|${nomUsina.toUpperCase()}|${ceg}|${taxa}`;
      const prev = sinTaxLatest.get(sk);
      if (!prev || numVersao > prev.numVersao || (numVersao === prev.numVersao && dinCalc > prev.dinCalc)) {
        sinTaxLatest.set(sk, { mesOns, nomUsina, ceg, taxa, valTaxa, numVersao, dinCalc });
      }
    }
  }

  // Consolidar taxas oficiais publicadas ONS para as 12 UHEs CTG (popula PERF_ONS_TAXAS)
  const taxasOnsCtgMap = new Map();
  for (const [k, v] of ctgTaxLatest.entries()) {
    const [ceg, mesOns, taxa] = k.split('|');
    if (taxa !== 'TEIFA' && taxa !== 'TEIP') continue;
    const pk = `${ceg}|${mesOns}`;
    if (!taxasOnsCtgMap.has(pk)) {
      taxasOnsCtgMap.set(pk, {
        cod_ceg: ceg,
        mes: mesOns,
        teifa: null,
        teifa_versao: null,
        teip: null,
        teip_versao: null
      });
    }
    const slot = taxasOnsCtgMap.get(pk);
    if (taxa === 'TEIFA') {
      slot.teifa = v.valTaxa;
      slot.teifa_versao = v.numVersao;
    } else if (taxa === 'TEIP') {
      slot.teip = v.valTaxa;
      slot.teip_versao = v.numVersao;
    }
  }
  const taxasOnsCtg = [...taxasOnsCtgMap.values()].sort(
    (a, b) => a.cod_ceg.localeCompare(b.cod_ceg) || a.mes.localeCompare(b.mes)
  );

  // Conciliação ONS (CTG)
  const conciliacao = [];
  for (const t of indicadoresCtg) {
    for (const [taxa, calc] of [['TEIFA', t.teifa], ['TEIP', t.teip]]) {
      const pub = ctgTaxLatest.get(`${t.cod_ceg}|${t.mes_fim_historico}|${taxa}`)?.valTaxa ?? null;
      const diffPp = calc !== null && pub !== null ? 100 * (calc - pub) : null;
      let status = 'OK';
      if (!t.janela_completa) status = 'HISTORICO_INCOMPLETO';
      else if (calc === null) status = 'SEM_DENOMINADOR';
      else if (pub === null) status = 'SEM_TAXA_ONS';
      else if (Math.abs(calc - pub) > 0.0000000051) status = 'DIVERGENCIA';
      conciliacao.push({
        cod_ceg: t.cod_ceg,
        usina: t.usina,
        mes_fim_historico: t.mes_fim_historico,
        mes_referencia_contabil: t.mes_referencia_contabil,
        meses_validos: t.meses_validos,
        janela_completa: t.janela_completa,
        meses_com_ressalva: t.meses_com_ressalva,
        taxa,
        calculada: calc,
        publicada: pub,
        diferenca_pp: diffPp,
        status
      });
    }
  }

  // 7. Universo SIN 2028 (projecao_sin.py)
  const capByCeg = new Map();
  for (const c of capUgsSin) {
    if (!capByCeg.has(c.cod_ceg)) capByCeg.set(c.cod_ceg, []);
    capByCeg.get(c.cod_ceg).push(c);
  }

  const cadastroSinFaixas = [];
  for (const t of sinHidroPlantNames.values()) {
    if (!t.cod_ceg) {
      if (t.nom_ons.toUpperCase() !== 'ITAIPU') {
        cadastroSinFaixas.push({
          id_sin: `TAX-${t.nom_ons.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
          usina: t.nom_ons,
          usina_cadastro: t.nom_ons,
          usina_ons: t.nom_ons,
          cod_ceg: '',
          faixa: 0,
          ugs: 0,
          pot_unit_mw: null,
          motorizacao: null,
          incluida: false,
          excluida: true,
          no_painel_base: true
        });
      }
      continue;
    }
    const ugs = capByCeg.get(t.cod_ceg) || [];
    if (!ugs.length) continue;
    const upperOns = t.nom_ons.toUpperCase();
    const matched = ugs.map((c) => {
      const normUg = c.nom_ug.toUpperCase().replace(/\s+/g, ' ');
      const nameMatch = upperOns === c.nom_cap.toUpperCase() || ` ${normUg} `.includes(` ${upperOns} `);
      return { ...c, nameMatch };
    });
    const hasNameMatch = matched.some((m) => m.nameMatch);
    const filtered = hasNameMatch ? matched.filter((m) => m.nameMatch) : matched;
    const faixasSet = new Set(filtered.map((m) => m.faixa_ug));
    const faixaMin = Math.min(...filtered.map((m) => m.faixa_ug));
    const motorizacao = filtered.map((m) => m.dat_op).filter(Boolean).sort().at(-1) || null;
    const nomCapMin = filtered.map((m) => m.nom_cap).sort()[0];
    const potUnitMw = filtered.length
      ? Number((filtered.reduce((s, m) => s + (m.pot || 0), 0) / filtered.length).toFixed(2))
      : null;

    let idSin;
    if (t.cod_ceg === CEG_BELO_MONTE && upperOns === 'BELO MONTE') idSin = 'SIN76';
    else if (t.cod_ceg === CEG_BELO_MONTE && upperOns.includes('PIMENTAL')) idSin = 'TAX165';
    else if (t.cod_ceg === CEG_ITAIPU && upperOns === 'ITAIPU 50 HZ') idSin = 'SIN83-50HZ';
    else if (t.cod_ceg === CEG_ITAIPU && upperOns === 'ITAIPU 60 HZ') idSin = 'SIN83';
    else idSin = `SIN-${t.cod_ceg}-${upperOns.replace(/[^A-Z0-9]+/g, '_')}`;

    const nFaixas = faixasSet.size;
    cadastroSinFaixas.push({
      id_sin: idSin,
      usina: nomCapMin,
      usina_cadastro: nomCapMin,
      usina_ons: t.nom_ons,
      cod_ceg: t.cod_ceg,
      faixa: nFaixas === 1 && t.cod_ceg !== CEG_HENRY_BORDEN ? faixaMin : 0,
      ugs: filtered.length,
      pot_unit_mw: potUnitMw,
      motorizacao,
      incluida: nFaixas === 1 && t.cod_ceg !== CEG_HENRY_BORDEN && t.cod_ceg !== CEG_ITAIPU,
      excluida: nFaixas > 1 || t.cod_ceg === CEG_HENRY_BORDEN,
      no_painel_base: true
    });
  }

  // Itaipu Geral (20 UGs, Faixa 5)
  const itaipuUgs = capByCeg.get(CEG_ITAIPU) || [];
  if (itaipuUgs.length) {
    const itaipuPotUnit = Number((itaipuUgs.reduce((s, u) => s + (u.pot || 0), 0) / itaipuUgs.length).toFixed(2));
    cadastroSinFaixas.push({
      id_sin: 'SIN83-GERAL',
      usina: 'ITAIPU',
      usina_cadastro: 'ITAIPU',
      usina_ons: 'ITAIPU',
      cod_ceg: CEG_ITAIPU,
      faixa: 5,
      ugs: itaipuUgs.length,
      pot_unit_mw: itaipuPotUnit,
      motorizacao: itaipuUgs.map((u) => u.dat_op).filter(Boolean).sort().at(-1) || null,
      incluida: true,
      excluida: false,
      no_painel_base: true
    });
  }
  cadastroSinFaixas.sort((a, b) => a.faixa - b.faixa || a.usina_cadastro.localeCompare(b.usina_cadastro) || a.usina_ons.localeCompare(b.usina_ons));

  // Pivotar histórico SIN por competência
  const sinPivot = new Map();
  for (const row of sinTaxLatest.values()) {
    const pk = `${row.mesOns}|${row.nomUsina.toUpperCase()}|${row.ceg}`;
    if (!sinPivot.has(pk)) {
      sinPivot.set(pk, { mesOns: row.mesOns, nomUpper: row.nomUsina.toUpperCase(), ceg: row.ceg, teifaPct: null, teipPct: null });
    }
    const slot = sinPivot.get(pk);
    if (row.taxa === 'TEIFA' && row.valTaxa !== null) slot.teifaPct = row.valTaxa * 100;
    if (row.taxa === 'TEIP' && row.valTaxa !== null) slot.teipPct = row.valTaxa * 100;
  }

  // Indexar cadastro SIN para join rápido
  const sinByNameCeg = new Map();
  for (const s of cadastroSinFaixas) {
    sinByNameCeg.set(`${s.usina_ons.toUpperCase()}|${s.cod_ceg}`, s);
    if (s.id_sin === 'SIN83-GERAL') {
      sinByNameCeg.set('ITAIPU|', s);
    }
  }

  const sinTaxasHist = {};
  let maxSinMesOns = null;
  for (const p of sinPivot.values()) {
    const s = sinByNameCeg.get(`${p.nomUpper}|${p.ceg}`);
    if (!s) continue;
    const ym = p.mesOns.slice(0, 7);
    if (!sinTaxasHist[ym]) sinTaxasHist[ym] = {};
    sinTaxasHist[ym][s.id_sin] = [
      p.teifaPct === null ? null : Number(p.teifaPct.toFixed(6)),
      p.teipPct === null ? null : Number(p.teipPct.toFixed(6))
    ];
    if (!maxSinMesOns || p.mesOns > maxSinMesOns) maxSinMesOns = p.mesOns;
  }

  const sinMeses = Object.keys(sinTaxasHist).sort().reverse();
  const latestSinYm = maxSinMesOns ? maxSinMesOns.slice(0, 7) : null;
  const latestSinMap = latestSinYm ? (sinTaxasHist[latestSinYm] || {}) : {};
  const limiteMotorizacao = latestSinYm ? `${moveMonth(latestSinYm, -59)}-01` : null;

  const sinUsinas = cadastroSinFaixas.map((s) => {
    const pair = latestSinMap[s.id_sin];
    const teifaPct = pair && Number.isFinite(pair[0]) ? pair[0] : null;
    const teipPct = pair && Number.isFinite(pair[1]) ? pair[1] : null;
    const idAtualPct = teifaPct !== null && teipPct !== null
      ? (1 - teifaPct / 100) * (1 - teipPct / 100) * 100
      : null;
    const validaCalculo = Boolean(
      s.no_painel_base
      && s.incluida
      && !s.excluida
      && s.faixa >= 1 && s.faixa <= 5
      && s.ugs > 0
      && s.motorizacao
      && limiteMotorizacao
      && s.motorizacao <= limiteMotorizacao
      && teifaPct !== null
      && teipPct !== null
    );
    return {
      ...s,
      mes_ons: maxSinMesOns,
      teifa_pct: teifaPct,
      teip_pct: teipPct,
      id_atual_pct: idAtualPct,
      valida_calculo: validaCalculo,
      usina_ctg: CTG_BY_CEG.has(s.cod_ceg)
    };
  });

  // Projeção consolidada das 5 faixas SIN (padrão sem Itaipu na tabela SQL base; UI controla checkbox)
  const projecaoFaixas = [1, 2, 3, 4, 5].map((f) => {
    const meta = FAIXAS_META[f];
    const elegiveis = sinUsinas.filter((u) => u.faixa === f && u.valida_calculo);
    const ugsSin = elegiveis.reduce((s, u) => s + u.ugs, 0);
    const teifaProj = ugsSin > 0 ? elegiveis.reduce((s, u) => s + u.ugs * u.teifa_pct, 0) / ugsSin : null;
    const teipProj = ugsSin > 0 ? elegiveis.reduce((s, u) => s + u.ugs * u.teip_pct, 0) / ugsSin : null;
    const idProj = teifaProj !== null && teipProj !== null
      ? 100 * (1 - teifaProj / 100) * (1 - teipProj / 100)
      : null;
    return {
      ...meta,
      mes_ons: maxSinMesOns,
      ugs_sin: ugsSin,
      usinas_sin: elegiveis.length,
      teifa_proj_pct: teifaProj,
      teip_proj_pct: teipProj,
      id_proj_2028_pct: idProj,
      delta_2028_2022_pp: idProj !== null ? idProj - meta.id_ref_2022_pct : null
    };
  });

  const usinas = [...referenciasByCeg.values()].sort((a, b) => a.usina.localeCompare(b.usina, 'pt-BR'));
  const latestConc = conciliacao.filter((c) => c.mes_fim_historico === maxMes);
  const okCount = latestConc.filter((c) => c.status === 'OK').length;

  return {
    mes_base: maxMes.slice(0, 7),
    gerado_utc: new Date().toISOString(),
    conciliacao_resumo: {
      mes: maxMes.slice(0, 7),
      ok: okCount,
      total: latestConc.length
    },
    usinas,
    ugs: dimUgsCtg.map((u) => ({ cod_ceg: u.cod_ceg, ug: u.numero_ug, unidade: u.unidade, potencia_mw: u.potencia_mw })),
    horas: horasUgMensalCtg,
    mensal: taxasMensaisCtg,
    acumulado: indicadoresCtg,
    taxas_ons_ctg: taxasOnsCtg,
    conciliacao,
    auditoria_fechamento: auditoriaFechamento,
    projecao_faixas: projecaoFaixas,
    sin_usinas: sinUsinas,
    sin_meses: sinMeses,
    sin_taxas_hist: sinTaxasHist,
    validacao_2022: VALIDACAO_2022_ANEXO_I
  };
}

function getSnapshotPath(dataDir = getDataDir()) {
  return path.join(dataDir, 'ons_snapshot.json');
}

function runOnsWorker(action, data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'onsDatasetWorker.js'), {
      workerData: { action, ...data }
    });
    worker.once('message', ({ value, error }) => {
      if (error) reject(Object.assign(new Error(error.message), { code: error.code }));
      else resolve(value);
    });
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error('Worker ONS terminou sem resultado (código ' + code + ').')));
  });
}

function useOnsWorker() {
  return process.env.ENG_ONS_WORKER !== 'false';
}

async function getStochasticOnsHours(dataDir = getDataDir()) {
  if (activeSync?.snapPath === getSnapshotPath(dataDir)) await activeSync.inputsReady.catch(() => {});
  return useOnsWorker() ? runOnsWorker('stochastic', { dataDir }) : readStochasticOnsHours(dataDir);
}

async function rebuildSnapshot(dataDir, beforePublish = async () => {}) {
  const dest = getSnapshotPath(dataDir);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = [dest, process.pid, crypto.randomUUID(), 'tmp'].join('.');
  try {
    let dataset;
    if (useOnsWorker()) {
      dataset = await runOnsWorker('prepare', { dataDir, tmp });
    } else {
      dataset = await computeOnsDatasetFromParquets(dataDir);
      await fsp.writeFile(tmp, JSON.stringify(dataset), 'utf8');
    }
    await beforePublish(dataset);
    await fsp.rename(tmp, dest);
    const stat = await fsp.stat(dest);
    cachedDataset = dataset;
    cachedSnapPath = dest;
    cachedMtime = stat.mtimeMs;
    cachedStatCheckedAt = Date.now();
    clearAllCaches();
    return dataset;
  } finally {
    await fsp.unlink(tmp).catch(() => {});
  }
}

async function hasNewerOnsParameters(dataDir, snapshotMtime) {
  const directory = path.join(dataDir, 'parametros');
  const files = await fsp.readdir(directory).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const parameters = files.filter((file) => /^TAXA_TEIF_TEIP_PARAM_\d{4}\.parquet$/i.test(file));
  const stats = await Promise.all(parameters.map((file) => fsp.stat(path.join(directory, file)).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  })));
  return stats.some((stat) => stat && Math.max(stat.mtimeMs, stat.ctimeMs) > snapshotMtime);
}

/** Retorna o dataset ONS atual (memória -> snapshot em disco -> recomputação dos Parquets) com deduplicação em voo. */
async function getOnsDataset(dataDir = getDataDir()) {
  const snapPath = getSnapshotPath(dataDir);
  const now = Date.now();
  if (cachedDataset && cachedSnapPath === snapPath && (now - cachedStatCheckedAt) < DATASET_STAT_THROTTLE_MS) {
    return cachedDataset;
  }
  if (inFlightDatasetLoads.has(snapPath)) {
    return inFlightDatasetLoads.get(snapPath);
  }
  const runningSync = activeSync?.snapPath === snapPath ? activeSync.promise : null;
  const loadPromise = (async () => {
    let stat;
    try {
      stat = await fsp.stat(snapPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!runningSync) return rebuildSnapshot(dataDir);
      await runningSync;
      if (cachedDataset && cachedSnapPath === snapPath) return cachedDataset;
      return rebuildSnapshot(dataDir);
    }
    // Enquanto o job baixa ou prepara os dados, deixa o snapshot publicado disponível.
    if (!runningSync && await hasNewerOnsParameters(dataDir, stat.mtimeMs)) {
      return rebuildSnapshot(dataDir);
    }
    if (cachedDataset && cachedSnapPath === snapPath && cachedMtime >= stat.mtimeMs) {
      cachedStatCheckedAt = Date.now();
      return cachedDataset;
    }
    const parsed = useOnsWorker()
      ? await runOnsWorker('read', { snapPath })
      : JSON.parse(await fsp.readFile(snapPath, 'utf8'));
    if (cachedDataset && cachedSnapPath === snapPath && cachedMtime >= stat.mtimeMs) {
      return cachedDataset;
    }
    cachedDataset = parsed;
    cachedSnapPath = snapPath;
    cachedMtime = stat.mtimeMs;
    cachedStatCheckedAt = Date.now();
    return parsed;
  })().finally(() => {
    inFlightDatasetLoads.delete(snapPath);
  });
  inFlightDatasetLoads.set(snapPath, loadPromise);
  return loadPromise;
}

/** Dispara atualização ONS (com ou sem download) em background com proteção contra concorrência. */
function triggerSync({ action = 'recalcular', yearStart = 2020, yearEnd = new Date().getFullYear(), replaceParameters = false } = {}) {
  if (jobState.status === 'running') {
    const error = new Error('Já existe uma atualização ONS em andamento. Aguarde a conclusão.');
    error.statusCode = 409;
    throw error;
  }
  const allowedActions = ['recalcular', 'atualizar_ons', 'somente_baixar', 'recriar_parametros_sql'];
  if (!allowedActions.includes(action)) {
    const error = new Error(`Ação ONS inválida: ${action}`);
    error.statusCode = 400;
    throw error;
  }
  const years = normalizeYearRange(yearStart, yearEnd);

  const shouldDownload = action === 'atualizar_ons' || action === 'somente_baixar' || action === 'recriar_parametros_sql';
  const shouldReplaceAll = Boolean(replaceParameters) || action === 'recriar_parametros_sql';
  const dataDir = getDataDir();
  const snapPath = getSnapshotPath(dataDir);
  const previousLoad = inFlightDatasetLoads.get(snapPath);
  jobState.id = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  jobState.action = action;
  jobState.status = 'running';
  jobState.startedAt = new Date().toISOString();
  jobState.finishedAt = null;
  jobState.error = null;
  jobState.logs = [];
  jobState.summary = null;
  appendLog(`Iniciando job ONS (${action}${shouldReplaceAll ? ', limpeza+recarga SQL' : ''})`);

  const inputsReady = (async () => {
    await previousLoad?.catch(() => {});
    if (shouldDownload) {
      await downloadOnsFiles(dataDir, years.start, years.end);
      jobState.lastCheckedAt = new Date().toISOString();
    }
  })();
  const promise = (async () => {
    try {
      await inputsReady;
      if (action !== 'somente_baixar') {
        appendLog('Processando e validando Parquets ONS/MME (60 meses + projeção SIN 2028)...');
        let sqlSync;
        const dataset = await rebuildSnapshot(dataDir, async (computed) => {
          appendLog('Base ONS recalculada: mês base ' + computed.mes_base
            + ' · conciliação ' + computed.conciliacao_resumo.ok + '/' + computed.conciliacao_resumo.total + ' OK.');
          const { syncOnsDataToSqlServer } = require('../repositories/onsSyncRepository');
          sqlSync = await syncOnsDataToSqlServer(computed, { replaceParameters: shouldReplaceAll });
        });
        if (sqlSync.skipped) {
          appendLog(`SQL Server: ${sqlSync.reason}`);
        } else {
          appendLog(
            `SQL Server sincronizado (${sqlSync.mappedPlants} UHEs, ${sqlSync.mappedUnits} UGs): `
            + `PERF_ONS_PARAMETROS (+${sqlSync.parametros.inserted} / ~${sqlSync.parametros.updated} / -${sqlSync.parametros.deleted}, ${sqlSync.parametros.totalValid} válidos), `
            + `PERF_ONS_TAXAS (+${sqlSync.taxas.inserted} / ~${sqlSync.taxas.updated}), `
            + `PERF_PROJECOES_TAXAS (~${sqlSync.projecoesTaxasUpdated}), `
            + `PERF_KPI_PARAMETROS (+${sqlSync.kpiParametros.inserted} / ~${sqlSync.kpiParametros.updated}, YTD ~${sqlSync.kpiParametros.ytdFixed}, alinhados ~${sqlSync.kpiParametros.alignedOther}).`
          );
        }
        jobState.summary = {
          mes_base: dataset.mes_base,
          conciliacao: dataset.conciliacao_resumo,
          sin_usinas: dataset.sin_usinas.length,
          sqlSync
        };
      }
      const skippedSql = jobState.summary?.sqlSync?.skipped;
      jobState.status = skippedSql ? 'warning' : 'success';
      jobState.finishedAt = new Date().toISOString();
      if (action === 'atualizar_ons' && !skippedSql) jobState.lastSuccessfulSyncAt = jobState.finishedAt;
      appendLog(skippedSql
        ? 'Consulta ONS concluída, mas os dados NÃO foram consolidados no SQL Server.'
        : 'Atualização ONS concluída com sucesso.');
    } catch (error) {
      jobState.status = 'error';
      jobState.error = error.message;
      jobState.finishedAt = new Date().toISOString();
      appendLog(`ERRO: ${error.message}`);
    } finally {
      await persistSyncState().catch((error) => {
        appendLog("ERRO ao persistir estado ONS: " + error.message);
        console.error("Falha ao persistir estado ONS:", error.message);
      });
    }
  })().finally(() => { activeSync = null; });
  activeSync = { snapPath, inputsReady, promise };

  return getSyncStatus();
}

/** Agenda atualização periódica dos dados ONS (padrão 24h; 0 desativa). */
function startAutoUpdate(intervalHoursOverride = undefined) {
  stopAutoUpdate();
  if (jobState.status === "idle") restoreSyncState();
  const raw = intervalHoursOverride !== undefined
    ? intervalHoursOverride
    : Number(process.env.ONS_AUTO_UPDATE_HOURS ?? 24);
  if (!Number.isFinite(raw) || raw <= 0) return null;

  const intervalMs = Math.max(300000, raw * 3600000);
  const runCycle = () => {
    try {
      triggerSync({
        action: 'atualizar_ons',
        yearStart: Number(process.env.ONS_YEAR_START) || 2020,
        yearEnd: new Date().getFullYear()
      });
    } catch {
      // Ignora se já houver execução em andamento.
    }
  };

  // O download isolado não confirma uma sincronização SQL bem-sucedida.
  const lastSuccessMs = Date.parse(jobState.lastSuccessfulSyncAt || '');
  const ageMs = Number.isFinite(lastSuccessMs) ? Math.max(0, Date.now() - lastSuccessMs) : intervalMs;
  const initialDelayMs = Math.max(30000, intervalMs - ageMs);

  autoUpdateTimer = setTimeout(() => {
    runCycle();
    autoUpdateTimer = setInterval(runCycle, intervalMs);
    autoUpdateTimer.unref?.();
  }, initialDelayMs);
  autoUpdateTimer.unref?.();
  return autoUpdateTimer;
}

function stopAutoUpdate() {
  if (autoUpdateTimer) {
    clearTimeout(autoUpdateTimer);
    clearInterval(autoUpdateTimer);
    autoUpdateTimer = null;
  }
}

module.exports = {
  getDataDir,
  getSyncStatus,
  computeOnsDatasetFromParquets,
  getOnsDataset,
  readStochasticOnsHours,
  getStochasticOnsHours,
  triggerSync,
  startAutoUpdate,
  stopAutoUpdate,
  downloadOnsFiles
};
