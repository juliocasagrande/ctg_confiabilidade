'use strict';
const { inflateRaw } = require('node:zlib');
const { promisify } = require('node:util');
const { SaxesParser } = require('saxes');
const inflate = promisify(inflateRaw);
const LIMITS = Object.freeze({ compressed: 8 * 1024 * 1024, expanded: 32 * 1024 * 1024,
  entries: 256, rows: 20000, columns: 64, cells: 200000, sheets: 16, nodes: 1000000, events: 10000 });
const invalid = () => Object.assign(new Error('Arquivo XLSX inválido ou não suportado.'), { statusCode: 400 });
const tooLarge = () => Object.assign(new Error('A planilha excede os limites de tamanho ou complexidade permitidos.'), { statusCode: 413 });
let busy = false;
async function withWorkbookSlot(work) {
  if (busy) throw Object.assign(new Error('Outra operação Excel está em andamento. Tente novamente.'), { statusCode: 429 });
  busy = true;
  try { return await work(); } finally { busy = false; }
}
const columnNumber = value => [...value.toUpperCase()].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0);
function validateReference(value) {
  for (const part of String(value).replaceAll('$', '').trim().split(/\s+/)) {
    const range = /^([A-Za-z]+)([1-9][0-9]*)(?::([A-Za-z]+)([1-9][0-9]*))?$/.exec(part);
    if (!range) throw invalid();
    if (columnNumber(range[1]) > LIMITS.columns || columnNumber(range[3] || range[1]) > LIMITS.columns
      || Number(range[2]) > LIMITS.rows || Number(range[4] || range[2]) > LIMITS.rows) throw tooLarge();
  }
}
function validateXml(buffer, counts, isSpreadsheetPart = true) {
  const parser = new SaxesParser();
  let deferredValidation = false;
  let deferredRangesFound = false;
  let rangeText = null;
  function validateRanges(value) {
    validateReference(value);
    for (const part of String(value).replaceAll('$', '').trim().split(/\s+/)) {
      const range = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(part);
      counts.ranges += (Math.abs(columnNumber(range[3] || range[1]) - columnNumber(range[1])) + 1)
        * (Math.abs(Number(range[4] || range[2]) - Number(range[2])) + 1);
      if (counts.ranges > LIMITS.cells) throw tooLarge();
    }
  }
  parser.on('error', () => { throw invalid(); });
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', node => {
    if (++counts.nodes > LIMITS.nodes) throw tooLarge();
    if (rangeText !== null) throw invalid();
    const tag = node.name.split(':').pop();
    if (!isSpreadsheetPart) {
      if (tag === 'worksheet' || tag === 'workbook') throw invalid();
      return;
    }
    const attrs = node.attributes;
    // Nomes de filtros e impressão são removidos antes da leitura pelo ExcelJS.
    if (tag === 'sheet' && ++counts.sheets > LIMITS.sheets) throw tooLarge();
    if (tag === 'row' && (++counts.rows > LIMITS.rows
      || (attrs.r && (!/^[1-9]\d*$/.test(attrs.r) || Number(attrs.r) > LIMITS.rows)))) throw tooLarge();
    if (tag === 'c') { if (++counts.cells > LIMITS.cells) throw tooLarge(); if (attrs.r) validateReference(attrs.r); }
    if (tag === 'col') {
      for (const key of ['min', 'max']) if (attrs[key] && (!/^[1-9]\d*$/.test(attrs[key]) || Number(attrs[key]) > LIMITS.columns)) throw tooLarge();
    }
    if (tag !== 'selection') {
      for (const key of ['ref', 'sqref']) if (attrs[key]) validateReference(attrs[key]);
    }
    if (tag === 'mergeCell') validateRanges(attrs.ref || '');
    if (tag === 'dataValidation') {
      if (deferredValidation) throw invalid();
      if (attrs.sqref) validateRanges(attrs.sqref);
      else {
        // O Excel usa <xm:sqref> nas validações estendidas (x14).
        if (!node.name.includes(':')) throw invalid();
        deferredValidation = true;
        deferredRangesFound = false;
      }
    }
    if (tag === 'sqref' && deferredValidation) rangeText = '';
  });
  const collectRangeText = value => {
    if (rangeText === null) return;
    rangeText += value;
    if (rangeText.length > LIMITS.cells) throw tooLarge();
  };
  parser.on('text', collectRangeText);
  parser.on('cdata', collectRangeText);
  parser.on('closetag', node => {
    const tag = node.name.split(':').pop();
    if (tag === 'sqref' && rangeText !== null) {
      validateRanges(rangeText);
      rangeText = null;
      deferredRangesFound = true;
    }
    if (tag === 'dataValidation' && deferredValidation) {
      if (!deferredRangesFound) throw invalid();
      deferredValidation = false;
    }
  });
  parser.write(buffer.toString('utf8')).close();
}
/** Confere o diretório ZIP e limita a saída REAL do zlib antes do ExcelJS. */
async function validateWorkbookArchive(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw invalid();
  if (buffer.length > LIMITS.compressed) throw tooLarge();
  let end = -1;
  for (let pos = buffer.length - 22; pos >= Math.max(0, buffer.length - 65557); pos--) {
    if (buffer.readUInt32LE(pos) === 0x06054b50 && pos + 22 + buffer.readUInt16LE(pos + 20) === buffer.length) { end = pos; break; }
  }
  if (end < 0) throw invalid();
  const count = buffer.readUInt16LE(end + 10), size = buffer.readUInt32LE(end + 12), start = buffer.readUInt32LE(end + 16);
  if (count > LIMITS.entries) throw tooLarge();
  if (!count || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)
    || buffer.readUInt16LE(end + 8) !== count || start + size !== end) throw invalid();
  const counts = { expanded: 0, cells: 0, rows: 0, sheets: 0, nodes: 0, ranges: 0 };
  const names = new Set();
  function checkExtra(offset, length) {
    const end = offset + length;
    while (offset < end) {
      if (offset + 4 > end) throw invalid();
      const id = buffer.readUInt16LE(offset), size = buffer.readUInt16LE(offset + 2);
      if (id === 0x7075 || id === 0x0001 || offset + 4 + size > end) throw invalid();
      offset += 4 + size;
    }
  }
  let pos = start;
  for (let index = 0; index < count; index++) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== 0x02014b50) throw invalid();
    const flags = buffer.readUInt16LE(pos + 8), method = buffer.readUInt16LE(pos + 10);
    const packed = buffer.readUInt32LE(pos + 20), declared = buffer.readUInt32LE(pos + 24);
    const nameSize = buffer.readUInt16LE(pos + 28), extraSize = buffer.readUInt16LE(pos + 30), commentSize = buffer.readUInt16LE(pos + 32);
    const local = buffer.readUInt32LE(pos + 42), next = pos + 46 + nameSize + extraSize + commentSize;
    if (next > end || local + 30 > start || buffer.readUInt32LE(local) !== 0x04034b50
      || buffer.readUInt16LE(pos + 34) || (flags & 0x41) || ![0, 8].includes(method)
      || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method) throw invalid();
    const nameBytes = buffer.subarray(pos + 46, pos + 46 + nameSize), name = nameBytes.toString('utf8');
    if (!name || /[\x00\\]/.test(name) || name.startsWith('/') || names.has(name)
      || name.replace(/\/$/, '').split('/').some(part => !part || part === '.' || part === '..')) throw invalid();
    names.add(name); checkExtra(pos + 46 + nameSize, extraSize);
    const localNameSize = buffer.readUInt16LE(local + 26), localExtraSize = buffer.readUInt16LE(local + 28);
    const payload = local + 30 + localNameSize + localExtraSize;
    if (payload + packed > start || !nameBytes.equals(buffer.subarray(local + 30, local + 30 + localNameSize))) throw invalid();
    checkExtra(local + 30 + localNameSize, localExtraSize);
    const remaining = LIMITS.expanded - counts.expanded;
    if (declared > remaining) throw tooLarge();
    let data;
    try { data = method === 0 ? buffer.subarray(payload, payload + packed)
      : await inflate(buffer.subarray(payload, payload + packed), { maxOutputLength: Math.max(1, remaining) }); }
    catch (error) { if (error.code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(); throw invalid(); }
    if (data.length > remaining) throw tooLarge();
    if (data.length !== declared) throw invalid();
    counts.expanded += data.length;
    if (/\.(xml|rels)$/i.test(name)) validateXml(data, counts, /^xl\//i.test(name) && !/\.rels$/i.test(name));
    pos = next;
  }
  if (pos !== end) throw invalid();
}
module.exports = { LIMITS, validateWorkbookArchive, withWorkbookSlot };
