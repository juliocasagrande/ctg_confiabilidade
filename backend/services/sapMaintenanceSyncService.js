'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const ExcelJS = require('exceljs');
const { sql, getPool } = require('../config/database');
const { executiveCache } = require('./readCache');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DEFAULT_IMPORT_DIR = path.join(ROOT_DIR, 'Ajustes');
const SAP_DOWNLOAD_SCRIPT = path.join(ROOT_DIR, 'backend', 'scripts', 'sapFioriDownload.py');
const LOG_FILE = path.join(ROOT_DIR, 'logs', 'sap-maintenance-sync.log');
const STATE_FILE = path.join(ROOT_DIR, 'logs', 'sap_sync_state.json');

let autoUpdateTimer = null;
const jobState = {
  id: null,
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  error: null,
  lastSuccessfulSyncAt: null,
  summary: null,
  logs: []
};

const REQUIRED_FILES = Object.freeze({
  orders: 'Ordens de manutenção e operações.xlsx',
  notes: 'Notas PM.xlsx',
  confirmations: 'Confirmações de ordem de manutenção.xlsx'
});

const UNIT_TO_HOURS = Object.freeze({
  H: 1,
  HRS: 1,
  '001': 1,
  MIN: 1 / 60,
  D: 24,
  S: 168,
  MES: 720,
  MS: 720
});

/** Extrai descrição e código entre parênteses no padrão SAP, ex: "Texto (10000001)". */
function parseParenCode(val) {
  if (val == null) return { desc: null, code: null };
  const s = String(val).trim();
  if (!s) return { desc: null, code: null };
  const m = s.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (!m) return { desc: s, code: null };
  return { desc: m[1].trim() || null, code: m[2].trim() || null };
}

/** Converte valor numérico ou texto com unidade (ex: "12.5 H") para número. */
function parseNumber(val) {
  if (val == null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val).replace(/\s*[A-Za-z]+\s*$/i, '').replace(',', '.').trim();
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** Converte data do Excel (Date, serial numérico, ISO ou M/D/YYYY) para Date UTC. */
function parseExcelDate(val) {
  if (val == null || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return new Date(Date.UTC(val.getUTCFullYear(), val.getUTCMonth(), val.getUTCDate()));
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(val) * 86400000);
  }
  const s = String(val).trim();
  if (!s) return null;
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
  const usMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) return new Date(Date.UTC(Number(usMatch[3]), Number(usMatch[1]) - 1, Number(usMatch[2])));
  return null;
}

function toIsoDate(d) {
  return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
}

/** Normaliza prioridade SAP ("P1-Alta (A)", "(2)", "") para código nchar(2) da tabela. */
function parsePriority(val, defaultVal = 'D ') {
  const s = String(val ?? '').trim();
  if (!s) return defaultVal;
  if (/^P[1-4]/i.test(s)) return s.slice(0, 2).toUpperCase();
  const m = s.match(/\((\d)\)/);
  if (m && ['1', '2', '3', '4'].includes(m[1])) return `P${m[1]}`;
  return defaultVal;
}

/** Converte horas conforme a unidade SAP informada na confirmação. */
function convertToHours(rawValue, rawUnit, isEstorno = false) {
  const val = parseNumber(rawValue);
  const unit = String(rawUnit ?? 'H').trim().toUpperCase() || 'H';
  const factor = UNIT_TO_HOURS[unit] ?? 1;
  return (isEstorno ? -Math.abs(val) : val) * factor;
}

function isEstornoValue(val) {
  if (val === 1 || val === true) return true;
  const s = String(val ?? '').trim().toLowerCase();
  return s === '1' || s === 'sim' || s === 'true';
}

function trunc(val, maxLen) {
  if (val == null) return null;
  const s = String(val).trim();
  if (!s) return null;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function resolveImportDir(customDir = null) {
  const raw = customDir || process.env.SAP_MAINT_IMPORT_DIR || DEFAULT_IMPORT_DIR;
  return path.resolve(raw);
}

/** Inspeciona a pasta alvo e identifica quais dos 3 arquivos SAP estão presentes. */
function inspectImportFolder(importDir) {
  const dir = resolveImportDir(importDir);
  const files = {};
  const found = [];
  const missing = [];

  for (const [key, filename] of Object.entries(REQUIRED_FILES)) {
    const fullPath = path.join(dir, filename);
    const exists = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    files[key] = fullPath;
    if (exists) found.push(filename);
    else missing.push(filename);
  }

  let status = 'ready';
  if (found.length === 0) status = 'empty';
  else if (missing.length > 0) status = 'incomplete';

  return { dir, status, files, found, missing };
}

/** Lê todas as linhas de dados (ignorando o cabeçalho) da primeira planilha via stream. */
async function readSheetRows(filePath) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit'
  });
  let headers = null;
  const rows = [];
  for await (const ws of reader) {
    for await (const row of ws) {
      const vals = row.values.slice(1);
      if (!headers) {
        headers = vals.map((h) => String(h ?? '').trim());
        continue;
      }
      rows.push(vals);
    }
    break;
  }
  return { headers: headers || [], rows };
}

/**
 * Transforma as linhas brutas dos 3 arquivos Excel nas estruturas das tabelas PERF_SAP_*.
 */
function transformSapRows({ orderRows, noteRows, confRows, ctBySigla, validTipos, validPrios }) {
  const ordMap = new Map();
  const notaOrdSet = new Set();

  for (const r of orderRows) {
    const { desc, code: ordemStr } = parseParenCode(r[0]);
    if (!ordemStr || !/^\d+$/.test(ordemStr)) continue;
    const { code: tipo } = parseParenCode(r[1]);
    const { code: obj } = parseParenCode(r[2]);
    const { code: ct } = parseParenCode(r[3]);
    const horas = parseNumber(r[4]);
    const prio = parsePriority(r[5], null);
    const dtIniProg = parseExcelDate(r[6]);
    const dtCriacao = parseExcelDate(r[7]);
    const { code: notaStr } = parseParenCode(r[8]);
    const statusUsr = trunc(r[9], 50);
    const statusSis = trunc(r[10], 150);
    const dtRef = parseExcelDate(r[11]);
    const { code: planoStr } = parseParenCode(r[12]);
    const { code: autor } = parseParenCode(r[13]);

    if (notaStr && /^\d+$/.test(notaStr)) {
      notaOrdSet.add(`${notaStr}:${ordemStr}`);
    }

    if (!ordMap.has(ordemStr)) {
      ordMap.set(ordemStr, {
        ORDEM: ordemStr,
        DESCRICAO: trunc(desc, 500),
        TIPO: trunc(tipo, 50) || 'OUT',
        OBJETO_TECNICO: trunc(obj, 50),
        CENTRO_TRABALHO: trunc(ct, 50),
        DATA_CRIACAO: dtCriacao,
        DATA_REFERENCIA: dtRef,
        DATA_INICIO_PROG: dtIniProg,
        HORAS_TRABALHO_PLAN: horas,
        PRIORIDADE: prio && validPrios.has(prio.trim()) ? prio : null,
        AUTOR: trunc(autor, 50),
        STATUS_SISTEMA: statusSis,
        STATUS_USUARIO: statusUsr,
        PLANO_MANUTENCAO: planoStr && /^\d+$/.test(planoStr) ? Number(planoStr) : null
      });
    } else {
      ordMap.get(ordemStr).HORAS_TRABALHO_PLAN += horas;
    }
  }

  const notaMap = new Map();
  for (const r of noteRows) {
    const { desc, code: notaStr } = parseParenCode(r[0]);
    if (!notaStr || !/^\d+$/.test(notaStr)) continue;
    const { code: tipo } = parseParenCode(r[1]);
    const { code: obj } = parseParenCode(r[2]);
    const { code: ctSigla } = parseParenCode(r[3]);
    const dtCriacao = parseExcelDate(r[4]);
    const { code: ordemStr } = parseParenCode(r[5]);
    const prio = parsePriority(r[6], 'D ');
    const dtConclusao = parseExcelDate(r[7]);
    const statusSis = trunc(r[8], 50);
    const { code: autor } = parseParenCode(r[9]);
    const { code: centroPlan } = parseParenCode(r[10]);

    if (ordemStr && /^\d+$/.test(ordemStr)) {
      notaOrdSet.add(`${notaStr}:${ordemStr}`);
    }

    const ctId = ctSigla ? (ctBySigla.get(ctSigla.toUpperCase()) ?? null) : null;
    notaMap.set(notaStr, {
      NOTA: notaStr,
      DESCRICAO: trunc(desc, 150),
      TIPO: tipo && validTipos.has(tipo) ? tipo : null,
      OBJETO_TECNICO: trunc(obj, 200),
      CENTRO_TRABALHO: ctId,
      DATA_CRIACAO: dtCriacao,
      PRIORIDADE: prio && validPrios.has(prio.trim()) ? prio : 'D ',
      DATA_CONCLUSAO: dtConclusao,
      STATUS_SISTEMA: statusSis,
      AUTOR: trunc(autor, 50),
      CENTRO_PLANEJAMENTO: trunc(centroPlan, 10)
    });
  }

  const validNotaOrd = [];
  for (const pair of notaOrdSet) {
    const [n, o] = pair.split(':');
    if (notaMap.has(n) && ordMap.has(o)) {
      validNotaOrd.push({ NOTA: n, ORDEM: o });
    }
  }

  const confGroups = new Map();
  for (const r of confRows) {
    const { code: ordemStr } = parseParenCode(r[0]);
    if (!ordemStr || !ordMap.has(ordemStr)) continue;
    const isEstorno = isEstornoValue(r[6]);
    const dtIni = parseExcelDate(r[7]);
    const dtFim = parseExcelDate(r[8]);
    const hrs = convertToHours(r[2], r[3], isEstorno);
    const key = `${ordemStr}|${isEstorno ? 1 : 0}|${toIsoDate(dtIni)}|${toIsoDate(dtFim)}`;
    if (!confGroups.has(key)) {
      confGroups.set(key, {
        ORDEM: ordemStr,
        CONF_HORAS_TRABALHO: hrs,
        CONF_ESTORNO: isEstorno,
        DATA_INICIO_EXEC: dtIni,
        DATA_FIM_EXEC: dtFim
      });
    } else {
      confGroups.get(key).CONF_HORAS_TRABALHO += hrs;
    }
  }

  const counterByOrd = new Map();
  const confRecords = [];
  for (const rec of confGroups.values()) {
    const next = (counterByOrd.get(rec.ORDEM) || 0) + 1;
    counterByOrd.set(rec.ORDEM, next);
    confRecords.push({ ...rec, CONTADOR: next });
  }

  return {
    orders: [...ordMap.values()],
    notes: [...notaMap.values()],
    noteOrders: validNotaOrd,
    confirmations: confRecords
  };
}

/** Persiste os dados transformados nas 4 tabelas PERF_SAP_* em transação única. */
async function syncDatasetToSqlServer(pool, dataset) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    // 1. PERF_SAP_ORDENS_MANUT
    const stageOrd = new sql.Table('#StageOrdens');
    stageOrd.create = true;
    stageOrd.columns.add('ORDEM', sql.BigInt, { nullable: false });
    stageOrd.columns.add('DESCRICAO', sql.NVarChar(500), { nullable: true });
    stageOrd.columns.add('TIPO', sql.NVarChar(50), { nullable: false });
    stageOrd.columns.add('OBJETO_TECNICO', sql.NVarChar(50), { nullable: true });
    stageOrd.columns.add('CENTRO_TRABALHO', sql.NVarChar(50), { nullable: true });
    stageOrd.columns.add('DATA_CRIACAO', sql.Date, { nullable: false });
    stageOrd.columns.add('DATA_REFERENCIA', sql.Date, { nullable: true });
    stageOrd.columns.add('DATA_INICIO_PROG', sql.Date, { nullable: true });
    stageOrd.columns.add('HORAS_TRABALHO_PLAN', sql.Float, { nullable: true });
    stageOrd.columns.add('PRIORIDADE', sql.NChar(2), { nullable: true });
    stageOrd.columns.add('AUTOR', sql.NVarChar(50), { nullable: true });
    stageOrd.columns.add('STATUS_SISTEMA', sql.NVarChar(150), { nullable: true });
    stageOrd.columns.add('STATUS_USUARIO', sql.NVarChar(50), { nullable: true });
    stageOrd.columns.add('PLANO_MANUTENCAO', sql.Int, { nullable: true });

    for (const o of dataset.orders) {
      stageOrd.rows.add(
        o.ORDEM, o.DESCRICAO, o.TIPO, o.OBJETO_TECNICO, o.CENTRO_TRABALHO,
        o.DATA_CRIACAO, o.DATA_REFERENCIA, o.DATA_INICIO_PROG, o.HORAS_TRABALHO_PLAN,
        o.PRIORIDADE, o.AUTOR, o.STATUS_SISTEMA, o.STATUS_USUARIO, o.PLANO_MANUTENCAO
      );
    }
    await new sql.Request(tx).bulk(stageOrd);
    await new sql.Request(tx).query(`
      MERGE dbo.PERF_SAP_ORDENS_MANUT AS T
      USING #StageOrdens AS S ON T.ORDEM = S.ORDEM
      WHEN MATCHED THEN UPDATE SET
        T.DESCRICAO = S.DESCRICAO,
        T.TIPO = S.TIPO,
        T.OBJETO_TECNICO = S.OBJETO_TECNICO,
        T.CENTRO_TRABALHO = S.CENTRO_TRABALHO,
        T.DATA_CRIACAO = S.DATA_CRIACAO,
        T.DATA_REFERENCIA = S.DATA_REFERENCIA,
        T.DATA_INICIO_PROG = S.DATA_INICIO_PROG,
        T.HORAS_TRABALHO_PLAN = S.HORAS_TRABALHO_PLAN,
        T.PRIORIDADE = S.PRIORIDADE,
        T.AUTOR = S.AUTOR,
        T.STATUS_SISTEMA = S.STATUS_SISTEMA,
        T.STATUS_USUARIO = S.STATUS_USUARIO,
        T.PLANO_MANUTENCAO = S.PLANO_MANUTENCAO
      WHEN NOT MATCHED BY TARGET THEN INSERT (
        ORDEM, DESCRICAO, TIPO, OBJETO_TECNICO, CENTRO_TRABALHO,
        DATA_CRIACAO, DATA_REFERENCIA, DATA_INICIO_PROG, HORAS_TRABALHO_PLAN,
        PRIORIDADE, AUTOR, STATUS_SISTEMA, STATUS_USUARIO, PLANO_MANUTENCAO
      ) VALUES (
        S.ORDEM, S.DESCRICAO, S.TIPO, S.OBJETO_TECNICO, S.CENTRO_TRABALHO,
        S.DATA_CRIACAO, S.DATA_REFERENCIA, S.DATA_INICIO_PROG, S.HORAS_TRABALHO_PLAN,
        S.PRIORIDADE, S.AUTOR, S.STATUS_SISTEMA, S.STATUS_USUARIO, S.PLANO_MANUTENCAO
      );
    `);

    // 2. PERF_SAP_NOTAS_MANUT
    const stageNota = new sql.Table('#StageNotas');
    stageNota.create = true;
    stageNota.columns.add('NOTA', sql.BigInt, { nullable: false });
    stageNota.columns.add('DESCRICAO', sql.NVarChar(150), { nullable: true });
    stageNota.columns.add('TIPO', sql.NChar(10), { nullable: true });
    stageNota.columns.add('OBJETO_TECNICO', sql.NVarChar(200), { nullable: true });
    stageNota.columns.add('CENTRO_TRABALHO', sql.Int, { nullable: true });
    stageNota.columns.add('DATA_CRIACAO', sql.Date, { nullable: true });
    stageNota.columns.add('PRIORIDADE', sql.NChar(2), { nullable: true });
    stageNota.columns.add('DATA_CONCLUSAO', sql.Date, { nullable: true });
    stageNota.columns.add('STATUS_SISTEMA', sql.NVarChar(50), { nullable: true });
    stageNota.columns.add('AUTOR', sql.NVarChar(50), { nullable: true });
    stageNota.columns.add('CENTRO_PLANEJAMENTO', sql.NChar(10), { nullable: true });

    for (const n of dataset.notes) {
      stageNota.rows.add(
        n.NOTA, n.DESCRICAO, n.TIPO, n.OBJETO_TECNICO, n.CENTRO_TRABALHO,
        n.DATA_CRIACAO, n.PRIORIDADE, n.DATA_CONCLUSAO, n.STATUS_SISTEMA,
        n.AUTOR, n.CENTRO_PLANEJAMENTO
      );
    }
    await new sql.Request(tx).bulk(stageNota);
    await new sql.Request(tx).query(`
      MERGE dbo.PERF_SAP_NOTAS_MANUT AS T
      USING #StageNotas AS S ON T.NOTA = S.NOTA
      WHEN MATCHED THEN UPDATE SET
        T.DESCRICAO = S.DESCRICAO,
        T.TIPO = S.TIPO,
        T.OBJETO_TECNICO = S.OBJETO_TECNICO,
        T.CENTRO_TRABALHO = S.CENTRO_TRABALHO,
        T.DATA_CRIACAO = S.DATA_CRIACAO,
        T.PRIORIDADE = S.PRIORIDADE,
        T.DATA_CONCLUSAO = S.DATA_CONCLUSAO,
        T.STATUS_SISTEMA = S.STATUS_SISTEMA,
        T.AUTOR = S.AUTOR,
        T.CENTRO_PLANEJAMENTO = S.CENTRO_PLANEJAMENTO
      WHEN NOT MATCHED BY TARGET THEN INSERT (
        NOTA, DESCRICAO, TIPO, OBJETO_TECNICO, CENTRO_TRABALHO,
        DATA_CRIACAO, PRIORIDADE, DATA_CONCLUSAO, STATUS_SISTEMA, AUTOR, CENTRO_PLANEJAMENTO
      ) VALUES (
        S.NOTA, S.DESCRICAO, S.TIPO, S.OBJETO_TECNICO, S.CENTRO_TRABALHO,
        S.DATA_CRIACAO, S.PRIORIDADE, S.DATA_CONCLUSAO, S.STATUS_SISTEMA, S.AUTOR, S.CENTRO_PLANEJAMENTO
      );
    `);

    // 3. PERF_SAP_NOTAS_ORDENS
    const stageNO = new sql.Table('#StageNotasOrdens');
    stageNO.create = true;
    stageNO.columns.add('NOTA', sql.BigInt, { nullable: false });
    stageNO.columns.add('ORDEM', sql.BigInt, { nullable: false });
    for (const pair of dataset.noteOrders) {
      stageNO.rows.add(pair.NOTA, pair.ORDEM);
    }
    await new sql.Request(tx).bulk(stageNO);
    const noRes = await new sql.Request(tx).query(`
      MERGE dbo.PERF_SAP_NOTAS_ORDENS AS T
      USING #StageNotasOrdens AS S ON T.NOTA = S.NOTA AND T.ORDEM = S.ORDEM
      WHEN NOT MATCHED BY TARGET THEN INSERT (NOTA, ORDEM) VALUES (S.NOTA, S.ORDEM);
    `);

    // 4. PERF_SAP_ORDEM_CONF_HORAS
    await new sql.Request(tx).query('DELETE FROM dbo.PERF_SAP_ORDEM_CONF_HORAS');
    const confTable = new sql.Table('dbo.PERF_SAP_ORDEM_CONF_HORAS');
    confTable.create = false;
    confTable.columns.add('ORDEM', sql.BigInt, { nullable: false });
    confTable.columns.add('CONTADOR', sql.Int, { nullable: false });
    confTable.columns.add('CONF_HORAS_TRABALHO', sql.Float, { nullable: true });
    confTable.columns.add('CONF_ESTORNO', sql.Bit, { nullable: true });
    confTable.columns.add('DATA_INICIO_EXEC', sql.Date, { nullable: true });
    confTable.columns.add('DATA_FIM_EXEC', sql.Date, { nullable: true });

    for (const c of dataset.confirmations) {
      confTable.rows.add(c.ORDEM, c.CONTADOR, c.CONF_HORAS_TRABALHO, c.CONF_ESTORNO, c.DATA_INICIO_EXEC, c.DATA_FIM_EXEC);
    }
    await new sql.Request(tx).bulk(confTable);

    await tx.commit();
    return {
      orders: dataset.orders.length,
      notes: dataset.notes.length,
      newNoteOrderLinks: Number(noRes.rowsAffected?.[0] || 0),
      totalNoteOrderLinks: dataset.noteOrders.length,
      confirmations: dataset.confirmations.length
    };
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

/** Apaga os 3 arquivos SAP da pasta de origem após confirmação no banco. */
async function deleteImportedFiles(files) {
  const deleted = [];
  for (const filePath of Object.values(files)) {
    await fsp.unlink(filePath);
    deleted.push(filePath);
  }
  return deleted;
}

/** Executa o extrator Python + Playwright (`sapFioriDownload.py`) para baixar os 3 XLSX para a pasta alvo. */
function downloadSapReports({
  importDir = null,
  headed = false,
  pythonBin = process.env.SAP_PYTHON_BIN || 'python',
  logger = console
} = {}) {
  const targetDir = resolveImportDir(importDir);
  const args = [SAP_DOWNLOAD_SCRIPT, '--dir', targetDir, 'download'];
  if (headed) args.push('--headed');

  return new Promise((resolve, reject) => {
    logger.log(`[SAP Sync] Iniciando download SAP Fiori via Playwright para "${targetDir}"...`);
    const child = spawn(pythonBin, args, {
      cwd: ROOT_DIR,
      windowsHide: !headed,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });

    let summary = null;
    let stderrTail = '';

    const handleLines = (chunk, isErr = false) => {
      const text = chunk.toString('utf8');
      if (isErr) stderrTail = (stderrTail + text).slice(-2000);
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('SAP_DOWNLOAD_SUMMARY=')) {
          try {
            summary = JSON.parse(line.slice('SAP_DOWNLOAD_SUMMARY='.length));
          } catch (_) {
            // Ignora parse inválido
          }
          continue;
        }
        if (isErr) logger.warn(`[SAP Playwright] ${line}`);
        else logger.log(`[SAP Playwright] ${line}`);
      }
    };

    child.stdout.on('data', (chunk) => handleLines(chunk, false));
    child.stderr.on('data', (chunk) => handleLines(chunk, true));
    child.on('error', (err) => {
      reject(new Error(`Falha ao iniciar Python (${pythonBin}): ${err.message}`));
    });
    child.on('close', (code) => {
      if (code === 0 && (!summary || summary.overall_status === 'EXTRACTED')) {
        resolve(summary || { overall_status: 'EXTRACTED', output_dir: targetDir });
        return;
      }
      const failedReport = summary?.reports?.find((r) => r.error_code);
      const detail = failedReport
        ? `${failedReport.error_code}: ${failedReport.error_message}`
        : (stderrTail.trim() || `código de saída ${code}`);
      reject(new Error(`Download SAP Fiori falhou (${detail}).`));
    });
  });
}

/**
 * Executa o fluxo integrado: (opcional) download SAP Fiori -> inspeção da pasta ->
 * leitura/validação -> transação SQL -> invalidação de cache -> exclusão dos 3 arquivos.
 */
async function runSapMaintenanceImport({
  importDir = null,
  downloadFromSap = false,
  headed = false,
  dryRun = false,
  deleteAfterSync = true,
  logger = console
} = {}) {
  const startedAt = Date.now();
  let downloadSummary = null;

  if (downloadFromSap) {
    downloadSummary = await downloadSapReports({ importDir, headed, logger });
  }

  const inspection = inspectImportFolder(importDir);

  if (inspection.status === 'empty') {
    logger.log(`[SAP Sync] Nenhum arquivo SAP encontrado em "${inspection.dir}". Nada a fazer.`);
    return { status: 'skipped_empty', dir: inspection.dir, downloadSummary, deletedFiles: [] };
  }

  if (inspection.status === 'incomplete') {
    logger.warn(
      `[SAP Sync] Conjunto incompleto em "${inspection.dir}". `
      + `Encontrados: [${inspection.found.join(', ')}]. Faltando: [${inspection.missing.join(', ')}]. `
      + 'Nenhuma alteração foi feita no banco e nenhum arquivo foi apagado.'
    );
    return {
      status: 'skipped_incomplete',
      dir: inspection.dir,
      found: inspection.found,
      missing: inspection.missing,
      downloadSummary,
      deletedFiles: []
    };
  }

  logger.log(`[SAP Sync] 3 arquivos encontrados em "${inspection.dir}". Lendo planilhas...`);
  const [ordSheet, noteSheet, confSheet] = await Promise.all([
    readSheetRows(inspection.files.orders),
    readSheetRows(inspection.files.notes),
    readSheetRows(inspection.files.confirmations)
  ]);

  if (!ordSheet.rows.length || !noteSheet.rows.length || !confSheet.rows.length) {
    throw new Error(
      `Arquivo(s) SAP vazio(s): ordens=${ordSheet.rows.length}, notas=${noteSheet.rows.length}, confirmacoes=${confSheet.rows.length}.`
    );
  }

  const pool = await getPool();
  const [ctRes, tipoRes, prioRes] = await Promise.all([
    pool.request().query('SELECT ID, SIGLA FROM dbo.PERF_SAP_CENTRO_TRABALHO'),
    pool.request().query('SELECT ID FROM dbo.PERF_SAP_NOTA_TIPOS'),
    pool.request().query('SELECT ID FROM dbo.PERF_SAP_NOTA_PRIORIDADES')
  ]);

  const ctBySigla = new Map(ctRes.recordset.map((r) => [String(r.SIGLA || '').trim().toUpperCase(), Number(r.ID)]));
  const validTipos = new Set(tipoRes.recordset.map((r) => String(r.ID || '').trim()));
  const validPrios = new Set(prioRes.recordset.map((r) => String(r.ID || '').trim()));

  const dataset = transformSapRows({
    orderRows: ordSheet.rows,
    noteRows: noteSheet.rows,
    confRows: confSheet.rows,
    ctBySigla,
    validTipos,
    validPrios
  });

  if (!dataset.orders.length || !dataset.notes.length || !dataset.confirmations.length) {
    throw new Error(
      `Falha ao transformar dados SAP (registros válidos zerados): ordens=${dataset.orders.length}, notas=${dataset.notes.length}, confirmacoes=${dataset.confirmations.length}.`
    );
  }

  if (dryRun) {
    logger.log(
      `[SAP Sync] --dry-run concluído em ${((Date.now() - startedAt) / 1000).toFixed(1)}s: `
      + `${dataset.orders.length} ordens, ${dataset.notes.length} notas, `
      + `${dataset.noteOrders.length} vínculos, ${dataset.confirmations.length} confirmações. `
      + 'Nenhuma alteração gravada e arquivos preservados.'
    );
    return {
      status: 'dry_run',
      dir: inspection.dir,
      downloadSummary,
      counts: {
        orders: dataset.orders.length,
        notes: dataset.notes.length,
        noteOrders: dataset.noteOrders.length,
        confirmations: dataset.confirmations.length
      },
      deletedFiles: []
    };
  }

  logger.log(
    `[SAP Sync] Sincronizando no SQL Server: ${dataset.orders.length} ordens, ${dataset.notes.length} notas, `
    + `${dataset.noteOrders.length} vínculos, ${dataset.confirmations.length} confirmações...`
  );
  const counts = await syncDatasetToSqlServer(pool, dataset);
  executiveCache.clear();

  let deletedFiles = [];
  if (deleteAfterSync) {
    deletedFiles = await deleteImportedFiles(inspection.files);
    logger.log(`[SAP Sync] ${deletedFiles.length} arquivos apagados da pasta "${inspection.dir}".`);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  logger.log(`[SAP Sync] Atualização concluída com sucesso em ${elapsedSec}s.`);

  return {
    status: 'updated',
    dir: inspection.dir,
    downloadSummary,
    counts,
    deletedFiles,
    elapsedSec: Number(elapsedSec)
  };
}

/** Calcula milissegundos até o próximo horário HH:MM no relógio local do servidor. */
function msUntilNextDailyRun(timeStr = '07:00', now = new Date()) {
  const m = String(timeStr || '07:00').trim().match(/^(\d{1,2}):(\d{2})$/);
  const hour = m ? Math.min(23, Math.max(0, Number(m[1]))) : 7;
  const minute = m ? Math.min(59, Math.max(0, Number(m[2]))) : 0;

  const next = new Date(now.getTime());
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime() - now.getTime();
}

function appendJobLog(level, message) {
  const line = `${new Date().toISOString()} [${level}] ${message}`;
  jobState.logs.push(line);
  if (jobState.logs.length > 300) jobState.logs = jobState.logs.slice(-300);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
  } catch (_) {
    // Não interrompe sync se log falhar
  }
}

async function persistSyncState() {
  await fsp.mkdir(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(jobState, null, 2), 'utf8');
  await fsp.rename(tmp, STATE_FILE);
}

function restoreSyncState() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
    for (const key of Object.keys(jobState)) {
      if (Object.hasOwn(saved, key)) jobState[key] = saved[key];
    }
    if (!Array.isArray(jobState.logs)) jobState.logs = [];
    if (jobState.status === 'running') {
      jobState.status = 'error';
      jobState.error = 'Sincronização SAP interrompida pelo reinício do serviço.';
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Falha ao ler estado SAP:', err.message);
  }
}

function getSyncStatus() {
  return {
    ...jobState,
    logs: [...jobState.logs],
    importDir: resolveImportDir(),
    scheduleTime: String(process.env.SAP_AUTO_UPDATE_TIME || '07:00').trim(),
    autoUpdateEnabled: String(process.env.SAP_AUTO_UPDATE_ENABLED ?? 'true').toLowerCase() !== 'false',
    autoDownloadEnabled: String(process.env.SAP_AUTO_DOWNLOAD ?? 'true').toLowerCase() !== 'false'
  };
}

/** Dispara execução integrada assíncrona com proteção contra concorrência (igual ao ONS). */
function triggerSync({
  downloadFromSap = String(process.env.SAP_AUTO_DOWNLOAD ?? 'true').toLowerCase() !== 'false',
  importDir = null,
  dryRun = false,
  deleteAfterSync = true,
  headed = false
} = {}) {
  if (jobState.status === 'running') {
    throw Object.assign(new Error('Já existe uma sincronização SAP em andamento.'), { statusCode: 409 });
  }

  jobState.id = crypto.randomUUID().slice(0, 12);
  jobState.status = 'running';
  jobState.startedAt = new Date().toISOString();
  jobState.finishedAt = null;
  jobState.error = null;
  jobState.summary = null;
  jobState.logs = [];

  const logger = {
    log: (msg) => { console.log(msg); appendJobLog('INFO', msg); },
    warn: (msg) => { console.warn(msg); appendJobLog('WARN', msg); },
    error: (msg) => { console.error(msg); appendJobLog('ERROR', msg); }
  };

  (async () => {
    try {
      const result = await runSapMaintenanceImport({
        importDir,
        downloadFromSap,
        headed,
        dryRun,
        deleteAfterSync,
        logger
      });
      jobState.summary = result;
      jobState.status = result.status === 'skipped_incomplete' ? 'warning' : 'success';
      jobState.finishedAt = new Date().toISOString();
      if (result.status === 'updated') jobState.lastSuccessfulSyncAt = jobState.finishedAt;
    } catch (error) {
      jobState.status = 'error';
      jobState.error = error.message;
      jobState.finishedAt = new Date().toISOString();
      logger.error(`[SAP Sync] ERRO: ${error.message}`);
    } finally {
      await persistSyncState().catch((err) => console.error('Falha ao persistir estado SAP:', err.message));
    }
  })();

  return getSyncStatus();
}

/**
 * Agenda a rotina integrada (download SAP Fiori -> carga SQL -> exclusão das 3 planilhas)
 * diariamente às 07:00 dentro do próprio processo da aplicação (`server.js`), no mesmo padrão do ONS.
 */
function startAutoUpdate(timeOverride = undefined) {
  stopAutoUpdate();
  if (jobState.status === 'idle') restoreSyncState();

  const enabled = String(process.env.SAP_AUTO_UPDATE_ENABLED ?? 'true').toLowerCase() !== 'false';
  if (!enabled) return null;

  const scheduleTime = timeOverride || String(process.env.SAP_AUTO_UPDATE_TIME || '07:00').trim();

  const scheduleNext = () => {
    const delayMs = msUntilNextDailyRun(scheduleTime);
    autoUpdateTimer = setTimeout(() => {
      try {
        triggerSync();
      } catch (_) {
        // Ignora se já houver execução em andamento.
      }
      scheduleNext();
    }, delayMs);
    autoUpdateTimer.unref?.();
  };

  scheduleNext();
  return autoUpdateTimer;
}

function stopAutoUpdate() {
  if (autoUpdateTimer) {
    clearTimeout(autoUpdateTimer);
    autoUpdateTimer = null;
  }
}

module.exports = {
  REQUIRED_FILES,
  UNIT_TO_HOURS,
  DEFAULT_IMPORT_DIR,
  parseParenCode,
  parseNumber,
  parseExcelDate,
  parsePriority,
  convertToHours,
  isEstornoValue,
  resolveImportDir,
  inspectImportFolder,
  transformSapRows,
  downloadSapReports,
  runSapMaintenanceImport,
  msUntilNextDailyRun,
  getSyncStatus,
  triggerSync,
  startAutoUpdate,
  stopAutoUpdate
};
