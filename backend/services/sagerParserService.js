'use strict';

/**
 * Parser seguro e normalizador de planilhas brutas SAGER/ONS (.xlsx).
 * - Valida estrutura ZIP/OOXML, limites de tamanho/complexidade e rejeita macros/fórmulas essenciais.
 * - Nunca persiste arquivos, não extrai comentários/PII e não grava logs com dados operacionais.
 */

const crypto = require('node:crypto');
const { inflateRaw } = require('node:zlib');
const { promisify } = require('node:util');
const ExcelJS = require('exceljs');
const { SaxesParser } = require('saxes');
const { withWorkbookSlot } = require('./workbookSafety');
const { resolveCtgOnsMeta } = require('./onsCatalog');

const inflateRawAsync = promisify(inflateRaw);

const SAGER_LIMITS = Object.freeze({
  compressedBytes: 5 * 1024 * 1024,
  expandedBytes: 50 * 1024 * 1024,
  maxEntries: 256,
  maxRows: 55000,
  maxColumns: 64,
  maxEvents: 50000,
  maxHeaderScanRows: 20,
  processingTimeoutMs: 20000
});

/** Mapeamento inicial de prefixo SAGER -> sigla oficial CTG (validado contra cadastro/CEG). */
const SAGER_PREFIX_TO_SIGLA = Object.freeze({
  SPILS: 'ILS',
  SPJUP: 'JUP',
  SPTAQ: 'TAQ',
  SPCHV: 'CHV',
  SPCPV: 'CPV',
  SPROS: 'ROS',
  SPSAG: 'SAG',
  SCGAR: 'GAR',
  SPCNO1: 'CN1',
  SPCNO2: 'CN2',
  GOUHST: 'STO',
  SPJUR: 'JUR'
});

const HEADER_ALIASES = Object.freeze({
  unitCode: ['unidade geradora', 'equipamento', 'ug'],
  state: ['estado operativo', 'estado'],
  condition: ['condicao operativa', 'condicao'],
  origin: ['origem'],
  availableMW: ['disponibilidade', 'disponibilidade mw'],
  startDate: ['data inicio verificada', 'data inicio'],
  startTime: ['hora inicio verificada', 'hora inicio'],
  excluded: ['excluir sim nao', 'excluir'],
  onsEventId: ['numero ons obrigatorio para exclusao e alteracao de eventos', 'numero ons', 'n ons', 'no ons'],
  status: ['status preenchido pelo sistema', 'status', 'validacao agente']
});

const ESSENTIAL_COLUMNS = Object.freeze(['unitCode', 'state', 'startDate', 'startTime']);
const FORBIDDEN_FORMULA_FIELDS = Object.freeze([
  'unitCode', 'state', 'condition', 'origin', 'availableMW', 'startDate', 'startTime', 'excluded', 'onsEventId', 'status'
]);

function normalizeHeaderText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function createError(message, statusCode = 400, code = 'SAGER_PARSE_ERROR', details = null) {
  return Object.assign(new Error(message), { statusCode, code, ...(details ? { details } : {}) });
}

/** Valida XML de entrada OOXML contra XXE/DOCTYPE, suportando UTF-8 e UTF-16LE (BOM) do SAGER/ONS. */
function validateSagerXml(buffer) {
  let text;
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = buffer.subarray(2).toString('utf16le');
  } else if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    text = buffer.subarray(3).toString('utf8');
  } else {
    text = buffer.toString('utf8');
  }
  const parser = new SaxesParser();
  parser.on('error', () => { throw createError('Conteúdo XML inválido na planilha XLSX.', 400, 'SAGER_INVALID_XML'); });
  parser.on('doctype', () => { throw createError('DOCTYPE/XXE não permitido na planilha XLSX.', 415, 'SAGER_UNSAFE_XML'); });
  parser.write(text.replace(/^\uFEFF/, '')).close();
}

/** Valida integridade ZIP/OOXML, limites reais de descompressão e ausência de macros/vínculos. */
async function validateSagerWorkbookBuffer(buffer, fileName = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw createError('Arquivo XLSX inválido ou vazio.', 400, 'SAGER_INVALID_FILE');
  }
  const cleanName = String(fileName || '').trim();
  if (cleanName && /\.xlsm$/i.test(cleanName)) {
    throw createError('Arquivos com macros (.xlsm) não são permitidos.', 415, 'SAGER_XLSM_REJECTED');
  }
  if (cleanName && !/\.xlsx$/i.test(cleanName)) {
    throw createError('Envie exclusivamente uma planilha Excel (.xlsx) exportada do SAGER.', 415, 'SAGER_INVALID_EXTENSION');
  }
  if (buffer.length > SAGER_LIMITS.compressedBytes) {
    throw createError('O arquivo excede o limite máximo de 5 MiB.', 413, 'SAGER_FILE_TOO_LARGE');
  }
  if (buffer.readUInt32LE(0) !== 0x04034b50) {
    throw createError('Assinatura de arquivo XLSX/ZIP inválida.', 415, 'SAGER_INVALID_SIGNATURE');
  }

  let end = -1;
  for (let pos = buffer.length - 22; pos >= Math.max(0, buffer.length - 65557); pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50 && pos + 22 + buffer.readUInt16LE(pos + 20) === buffer.length) {
      end = pos;
      break;
    }
  }
  if (end < 0) throw createError('Estrutura ZIP da planilha XLSX inválida.', 400, 'SAGER_INVALID_ZIP');

  const count = buffer.readUInt16LE(end + 10);
  const size = buffer.readUInt32LE(end + 12);
  const start = buffer.readUInt32LE(end + 16);
  if (count > SAGER_LIMITS.maxEntries) {
    throw createError('A planilha excede o número máximo de entradas OOXML.', 413, 'SAGER_TOO_MANY_ENTRIES');
  }
  if (!count || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)
    || buffer.readUInt16LE(end + 8) !== count || start + size !== end) {
    throw createError('Diretório central ZIP inválido.', 400, 'SAGER_INVALID_ZIP');
  }

  let expandedTotal = 0;
  let hasWorkbookXml = false;
  let hasWorksheetXml = false;
  const names = new Set();
  let pos = start;

  for (let index = 0; index < count; index += 1) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw createError('Entrada ZIP corrompida.', 400, 'SAGER_INVALID_ZIP');
    }
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const packed = buffer.readUInt32LE(pos + 20);
    const declared = buffer.readUInt32LE(pos + 24);
    const nameSize = buffer.readUInt16LE(pos + 28);
    const extraSize = buffer.readUInt16LE(pos + 30);
    const commentSize = buffer.readUInt16LE(pos + 32);
    const local = buffer.readUInt32LE(pos + 42);
    const next = pos + 46 + nameSize + extraSize + commentSize;
    if (next > end || local + 30 > start || buffer.readUInt32LE(local) !== 0x04034b50
      || (flags & 0x01) || ![0, 8].includes(method)) {
      throw createError('Entrada ZIP criptografada ou não suportada.', 415, 'SAGER_UNSUPPORTED_ZIP');
    }

    const nameBytes = buffer.subarray(pos + 46, pos + 46 + nameSize);
    const name = nameBytes.toString('utf8');
    if (!name || /[\x00\\]/.test(name) || name.startsWith('/') || names.has(name)
      || name.replace(/\/$/, '').split('/').some((part) => !part || part === '.' || part === '..')) {
      throw createError('Caminho interno inválido no arquivo XLSX.', 400, 'SAGER_INVALID_ZIP_PATH');
    }
    names.add(name);

    if (/vbaProject\.bin$/i.test(name) || /^xl\/externalLinks\//i.test(name) || /^xl\/embeddings\//i.test(name)) {
      throw createError('Planilhas com macros, vínculos externos ou objetos embutidos não são permitidas.', 415, 'SAGER_UNSAFE_CONTENT');
    }
    if (/^xl\/workbook\.xml$/i.test(name)) hasWorkbookXml = true;
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) hasWorksheetXml = true;

    const localNameSize = buffer.readUInt16LE(local + 26);
    const localExtraSize = buffer.readUInt16LE(local + 28);
    const payload = local + 30 + localNameSize + localExtraSize;
    if (payload + packed > start) {
      throw createError('Payload ZIP fora dos limites.', 400, 'SAGER_INVALID_ZIP');
    }

    const remaining = SAGER_LIMITS.expandedBytes - expandedTotal;
    if (declared > remaining) {
      throw createError('A planilha descompactada excede o limite de 50 MiB.', 413, 'SAGER_EXPANDED_TOO_LARGE');
    }

    let data;
    try {
      data = method === 0
        ? buffer.subarray(payload, payload + packed)
        : await inflateRawAsync(buffer.subarray(payload, payload + packed), { maxOutputLength: Math.max(1, remaining) });
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') {
        throw createError('A planilha descompactada excede o limite de 50 MiB.', 413, 'SAGER_EXPANDED_TOO_LARGE');
      }
      throw createError('Falha ao descompactar planilha XLSX.', 400, 'SAGER_CORRUPT_ZIP');
    }

    if (data.length > remaining) {
      throw createError('A planilha descompactada excede o limite de 50 MiB.', 413, 'SAGER_EXPANDED_TOO_LARGE');
    }
    expandedTotal += data.length;
    if (/\.(xml|rels)$/i.test(name)) {
      validateSagerXml(data);
    }
    pos = next;
  }

  if (!hasWorkbookXml || !hasWorksheetXml) {
    throw createError('O arquivo ZIP não corresponde a uma planilha Excel (.xlsx) válida.', 415, 'SAGER_NOT_OOXML');
  }
}

/** Extrai timestamp opcional sugerido no nome do arquivo (apenas informativo; nunca usado como corte). */
function extractFileExportTimestampHint(fileName) {
  const match = String(fileName || '').match(/(\d{4})(\d{2})(\d{2})[-_](\d{2})(\d{2})/);
  if (!match) return null;
  const [, yyyy, mm, dd, hh, min] = match;
  const y = Number(yyyy);
  const m = Number(mm);
  const d = Number(dd);
  const h = Number(hh);
  const mi = Number(min);
  if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return `${yyyy}-${mm}-${dd}T${hh}:${min}:00-03:00`;
}

/** Converte data/hora civil em America/Sao_Paulo para epoch UTC (ms) e ISO local. */
function buildSaoPauloTimestamp(year, month, day, hour = 0, minute = 0, second = 0) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const pad2 = (n) => String(n).padStart(2, '0');
  const isoLocal = `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
  // Brasil aboliu horário de verão em 2019 (UTC-03:00 fixo). Para anos >= 2020 usamos -03:00 diretamente;
  // para datas anteriores consultamos o offset real de America/Sao_Paulo via Intl.
  let offsetMinutes = -180;
  if (year < 2020) {
    offsetMinutes = resolveSaoPauloOffsetMinutes(year, month, day, hour, minute);
  }
  const sign = offsetMinutes <= 0 ? '-' : '+';
  const absOff = Math.abs(offsetMinutes);
  const offsetStr = `${sign}${pad2(Math.floor(absOff / 60))}:${pad2(absOff % 60)}`;
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60000;
  return {
    utcMs,
    iso: `${isoLocal}${offsetStr}`,
    competence: `${year}-${pad2(month)}`,
    year,
    month,
    day,
    hour,
    minute,
    second
  };
}

function resolveSaoPauloOffsetMinutes(year, month, day, hour, minute) {
  try {
    const probeUtc = new Date(Date.UTC(year, month - 1, day, hour + 3, minute, 0));
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const parts = Object.fromEntries(dtf.formatToParts(probeUtc).map((p) => [p.type, Number(p.value)]));
    const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour === 24 ? 0 : parts.hour, parts.minute, 0);
    return Math.round((localAsUtc - probeUtc.getTime()) / 60000);
  } catch {
    return -180;
  }
}

function parseIsoSaoPaulo(isoString) {
  const text = String(isoString || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?(?:([+-]\d{2}):?(\d{2})|Z)?$/);
  if (!match) return null;
  const [, y, m, d, hh = '00', mi = '00', ss = '00', offH, offM] = match;
  if (offH && offM) {
    const parsed = Date.parse(text);
    if (!Number.isFinite(parsed)) return null;
    return {
      utcMs: parsed,
      iso: text,
      competence: `${y}-${m}`,
      year: Number(y),
      month: Number(m),
      day: Number(d),
      hour: Number(hh),
      minute: Number(mi),
      second: Number(ss)
    };
  }
  return buildSaoPauloTimestamp(Number(y), Number(m), Number(d), Number(hh), Number(mi), Number(ss));
}

function extractPrimitiveCell(cell) {
  if (!cell) return { value: null, isFormula: false };
  const raw = cell.value;
  if (raw === null || raw === undefined) return { value: null, isFormula: false };
  if (cell.type === ExcelJS.ValueType.Formula || (typeof raw === 'object' && raw !== null && ('formula' in raw || 'sharedFormula' in raw))) {
    return { value: raw.result ?? null, isFormula: true };
  }
  if (raw instanceof Date) return { value: raw, isFormula: false };
  if (typeof raw === 'object') {
    if (Array.isArray(raw.richText)) {
      return { value: raw.richText.map((part) => part.text || '').join(''), isFormula: false };
    }
    if ('text' in raw) return { value: raw.text, isFormula: false };
    if ('error' in raw) return { value: null, isFormula: false, isError: true };
    return { value: null, isFormula: false };
  }
  return { value: raw, isFormula: false };
}

function parsePtBrNumber(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  if (typeof rawValue === 'number') return Number.isFinite(rawValue) ? rawValue : null;
  const text = String(rawValue).trim().replace(/\s+/g, '');
  if (!text) return null;
  if (!/^-?\d+(?:[.,]\d+)*$/.test(text)) return null;
  const normalized = text.includes(',') && text.includes('.')
    ? text.replace(/\./g, '').replace(',', '.')
    : text.replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function parseSagerDate(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  if (rawValue instanceof Date && !Number.isNaN(rawValue.getTime())) {
    return {
      year: rawValue.getUTCFullYear(),
      month: rawValue.getUTCMonth() + 1,
      day: rawValue.getUTCDate()
    };
  }
  if (typeof rawValue === 'number' && Number.isFinite(rawValue) && rawValue > 20000 && rawValue < 100000) {
    const wholeDays = Math.floor(rawValue + 1e-9);
    const utcMs = (wholeDays - 25569) * 86400 * 1000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) {
      return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate()
      };
    }
  }
  const text = String(rawValue).trim();
  const br = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (br) {
    return { year: Number(br[3]), month: Number(br[2]), day: Number(br[1]) };
  }
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  }
  return null;
}

function parseSagerTime(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  if (rawValue instanceof Date && !Number.isNaN(rawValue.getTime())) {
    return {
      hour: rawValue.getUTCHours(),
      minute: rawValue.getUTCMinutes(),
      second: rawValue.getUTCSeconds()
    };
  }
  if (typeof rawValue === 'number' && Number.isFinite(rawValue) && rawValue >= 0 && rawValue < 1) {
    const totalSeconds = Math.round(rawValue * 86400);
    const clamped = Math.min(86399, Math.max(0, totalSeconds));
    return {
      hour: Math.floor(clamped / 3600),
      minute: Math.floor((clamped % 3600) / 60),
      second: clamped % 60
    };
  }
  const text = String(rawValue).trim();
  const hm = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hm) {
    const hour = Number(hm[1]);
    const minute = Number(hm[2]);
    const second = Number(hm[3] || 0);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59) {
      return { hour, minute, second };
    }
  }
  return null;
}

function normalizeStatusCode(rawStatus) {
  const text = String(rawStatus ?? '').trim().toUpperCase();
  if (!text) return '';
  const match = text.match(/^([A-Z]{2,5})\b/);
  return match ? match[1] : text;
}

function parseExcludedFlag(rawExcluded) {
  const text = String(rawExcluded ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
  if (!text || text === 'NAO' || text === 'N' || text === 'NO' || text === 'FALSE' || text === '0') {
    return false;
  }
  if (text === 'SIM' || text === 'S' || text === 'YES' || text === 'TRUE' || text === '1') {
    return true;
  }
  return null;
}

/** Resolve o identificador SAGER (ex.: SPILS_14P4_UG5) para (prefix, sigla, unitNumber, cod_ceg). */
function parseSagerUnitCode(unitCode) {
  const raw = String(unitCode ?? '').trim().toUpperCase();
  if (!raw) return null;
  const match = raw.match(/^([A-Z0-9]+)_[^_]+_UG0*(\d+)$/);
  if (!match) return null;
  const prefix = match[1];
  const unitNumber = Number(match[2]);
  if (!Number.isInteger(unitNumber) || unitNumber <= 0) return null;
  const sigla = SAGER_PREFIX_TO_SIGLA[prefix] || null;
  const onsMeta = sigla ? resolveCtgOnsMeta({ sigla }) : null;
  return {
    unitCode: raw,
    prefix,
    sigla,
    unitNumber,
    cod_ceg: onsMeta?.cod_ceg || null
  };
}

function detectHeaderRow(worksheet) {
  const maxRow = Math.min(worksheet.rowCount, SAGER_LIMITS.maxHeaderScanRows);
  for (let r = 1; r <= maxRow; r += 1) {
    const row = worksheet.getRow(r);
    const columnMap = {};
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const normalized = normalizeHeaderText(extractPrimitiveCell(cell).value);
      if (!normalized) return;
      for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
        if (columnMap[field] !== undefined) continue;
        if (aliases.some((alias) => normalized === alias || normalized.startsWith(`${alias} `))) {
          columnMap[field] = colNumber;
        }
      }
    });
    if (ESSENTIAL_COLUMNS.every((field) => columnMap[field] !== undefined)) {
      return { headerRowNumber: r, columnMap };
    }
  }
  return null;
}

/**
 * Faz o parse completo de um buffer XLSX bruto do SAGER em memória.
 * Retorna eventos normalizados (sem comentários/PII) e metadados de auditoria.
 */
async function parseSagerWorkbookBuffer(buffer, { fileName = 'sager.xlsx' } = {}) {
  await validateSagerWorkbookBuffer(buffer, fileName);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return withWorkbookSlot(async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) {
      throw createError('A planilha SAGER não contém nenhuma aba legível.', 400, 'SAGER_EMPTY_WORKBOOK');
    }

    const headerInfo = detectHeaderRow(ws);
    if (!headerInfo) {
      throw createError(
        'Cabeçalho SAGER não reconhecido. Esperadas colunas: Unidade Geradora, Estado Operativo, Data Início Verificada e Hora Início Verificada.',
        422,
        'SAGER_HEADER_NOT_FOUND'
      );
    }

    const { headerRowNumber, columnMap } = headerInfo;
    const events = [];
    const errors = [];
    const statusDistribution = {};
    const stateDistribution = {};
    const conditionDistribution = {};
    const competenceCounts = new Map();
    let excludedCount = 0;
    let totalDataRows = 0;
    let earliestEventMs = Infinity;
    let latestEventMs = -Infinity;
    let earliestEventIso = null;
    let latestEventIso = null;

    for (let r = headerRowNumber + 1; r <= ws.rowCount; r += 1) {
      const row = ws.getRow(r);
      const unitCell = extractPrimitiveCell(row.getCell(columnMap.unitCode));
      const rawUnit = String(unitCell.value ?? '').trim();
      if (!rawUnit) continue;

      totalDataRows += 1;
      if (totalDataRows > SAGER_LIMITS.maxEvents) {
        throw createError(`A planilha ultrapassa o limite de ${SAGER_LIMITS.maxEvents} eventos.`, 413, 'SAGER_TOO_MANY_EVENTS');
      }

      // Rejeita fórmulas em campos essenciais
      for (const field of FORBIDDEN_FORMULA_FIELDS) {
        const colIdx = columnMap[field];
        if (!colIdx) continue;
        const info = extractPrimitiveCell(row.getCell(colIdx));
        if (info.isFormula) {
          throw createError(
            `Fórmula não permitida no campo ${field} (linha ${r}). Envie o arquivo bruto exportado do SAGER.`,
            422,
            'SAGER_FORMULA_REJECTED'
          );
        }
      }

      const parsedUnit = parseSagerUnitCode(rawUnit);
      if (!parsedUnit) {
        errors.push({ row: r, code: 'INVALID_UNIT_CODE', message: `Identificador de UG inválido na linha ${r}.` });
        continue;
      }

      const stateVal = String(extractPrimitiveCell(row.getCell(columnMap.state)).value ?? '').trim().toUpperCase();
      const conditionVal = columnMap.condition
        ? String(extractPrimitiveCell(row.getCell(columnMap.condition)).value ?? '').trim().toUpperCase()
        : '';
      const originVal = columnMap.origin
        ? String(extractPrimitiveCell(row.getCell(columnMap.origin)).value ?? '').trim().toUpperCase()
        : '';
      const availRaw = columnMap.availableMW
        ? extractPrimitiveCell(row.getCell(columnMap.availableMW)).value
        : null;
      const availableMW = parsePtBrNumber(availRaw);
      const dateParts = parseSagerDate(extractPrimitiveCell(row.getCell(columnMap.startDate)).value);
      const timeParts = parseSagerTime(extractPrimitiveCell(row.getCell(columnMap.startTime)).value);
      const excludedRaw = columnMap.excluded
        ? extractPrimitiveCell(row.getCell(columnMap.excluded)).value
        : '';
      const excluded = parseExcludedFlag(excludedRaw);
      const onsEventId = columnMap.onsEventId
        ? String(extractPrimitiveCell(row.getCell(columnMap.onsEventId)).value ?? '').trim()
        : '';
      const status = columnMap.status
        ? normalizeStatusCode(extractPrimitiveCell(row.getCell(columnMap.status)).value)
        : '';

      if (!stateVal) {
        errors.push({ row: r, code: 'MISSING_STATE', message: `Estado Operativo ausente na linha ${r}.` });
        continue;
      }
      if (!dateParts || !timeParts) {
        errors.push({ row: r, code: 'INVALID_DATETIME', message: `Data ou hora inválida na linha ${r}.` });
        continue;
      }
      const ts = buildSaoPauloTimestamp(
        dateParts.year,
        dateParts.month,
        dateParts.day,
        timeParts.hour,
        timeParts.minute,
        timeParts.second
      );
      if (!ts) {
        errors.push({ row: r, code: 'INVALID_DATETIME', message: `Data/hora fora do calendário na linha ${r}.` });
        continue;
      }
      if (excluded === null) {
        errors.push({ row: r, code: 'INVALID_EXCLUDED_FLAG', message: `Valor inválido na coluna Excluir? na linha ${r}.` });
        continue;
      }
      if (availableMW === null || availableMW < 0) {
        errors.push({ row: r, code: 'INVALID_AVAILABLE_MW', message: `Disponibilidade (MW) inválida ou ausente na linha ${r}.` });
        continue;
      }

      if (excluded) {
        excludedCount += 1;
        continue;
      }

      statusDistribution[status || 'VAZIO'] = (statusDistribution[status || 'VAZIO'] || 0) + 1;
      stateDistribution[stateVal] = (stateDistribution[stateVal] || 0) + 1;
      conditionDistribution[conditionVal || 'VAZIO'] = (conditionDistribution[conditionVal || 'VAZIO'] || 0) + 1;
      competenceCounts.set(ts.competence, (competenceCounts.get(ts.competence) || 0) + 1);

      if (ts.utcMs < earliestEventMs) {
        earliestEventMs = ts.utcMs;
        earliestEventIso = ts.iso;
      }
      if (ts.utcMs > latestEventMs) {
        latestEventMs = ts.utcMs;
        latestEventIso = ts.iso;
      }

      events.push({
        rowNumber: r,
        unitCode: parsedUnit.unitCode,
        prefix: parsedUnit.prefix,
        sigla: parsedUnit.sigla,
        cod_ceg: parsedUnit.cod_ceg,
        unitNumber: parsedUnit.unitNumber,
        state: stateVal,
        condition: conditionVal,
        origin: originVal,
        availableMW,
        startedAtMs: ts.utcMs,
        startedAtIso: ts.iso,
        competence: ts.competence,
        onsEventId,
        status
      });
    }

    if (!events.length) {
      throw createError('Nenhum evento operativo válido foi encontrado na planilha SAGER.', 422, 'SAGER_NO_EVENTS', { errors });
    }

    // Determina competência predominante e rejeita mistura não suportada de competências
    const sortedCompetences = [...competenceCounts.entries()].sort((a, b) => b[1] - a[1]);
    const primaryCompetence = sortedCompetences[0][0];
    const extraCompetences = sortedCompetences.slice(1).map(([comp]) => comp);
    const unsupportedCompetences = [];
    for (const comp of extraCompetences) {
      if (comp > primaryCompetence) {
        unsupportedCompetences.push(comp);
      } else {
        // Permite apenas eventos anteriores como estado de abertura (no máximo 1 por UG)
        const priorEvents = events.filter((ev) => ev.competence === comp);
        const byUnit = new Map();
        for (const ev of priorEvents) {
          byUnit.set(ev.unitCode, (byUnit.get(ev.unitCode) || 0) + 1);
        }
        if ([...byUnit.values()].some((count) => count > 1)) {
          unsupportedCompetences.push(comp);
        }
      }
    }
    if (unsupportedCompetences.length) {
      throw createError(
        `Mistura de competências não suportada no arquivo (${[primaryCompetence, ...unsupportedCompetences].join(', ')}).`,
        422,
        'SAGER_MIXED_COMPETENCE'
      );
    }

    return {
      source: {
        fileName: String(fileName || 'sager.xlsx').slice(0, 180),
        sha256,
        fileExportTimestampHint: extractFileExportTimestampHint(fileName)
      },
      competence: primaryCompetence,
      headerRowNumber,
      totalDataRows,
      validEventCount: events.length,
      excludedCount,
      earliestEventMs: Number.isFinite(earliestEventMs) ? earliestEventMs : null,
      earliestEventIso,
      latestEventMs: Number.isFinite(latestEventMs) ? latestEventMs : null,
      latestEventIso,
      statusDistribution,
      stateDistribution,
      conditionDistribution,
      errors,
      events
    };
  });
}

module.exports = {
  SAGER_LIMITS,
  SAGER_PREFIX_TO_SIGLA,
  buildSaoPauloTimestamp,
  parseIsoSaoPaulo,
  parsePtBrNumber,
  parseSagerDate,
  parseSagerTime,
  parseSagerUnitCode,
  extractFileExportTimestampHint,
  validateSagerWorkbookBuffer,
  parseSagerWorkbookBuffer
};
