'use strict';

const { createHash } = require('node:crypto');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { sql } = require('../config/database');
const { clearFidCaches } = require('./readCache');

/**
 * Remove referências a desenhos/gráficos que podem causar falha no reconcile do ExcelJS
 * em arquivos gerados por openpyxl, preservando integralmente células, valores e datas.
 */
async function sanitizeWorkbookForExcelJs(buffer) {
  try {
    const zip = await JSZip.loadAsync(buffer);
    let modified = false;
    for (const name of Object.keys(zip.files)) {
      if (name.startsWith('xl/drawings/')) {
        zip.remove(name);
        modified = true;
      } else if (name.endsWith('.rels')) {
        const xml = await zip.file(name).async('string');
        if (xml.includes('/drawing')) {
          zip.file(name, xml.replace(/<Relationship[^>]*\/drawing[^>]*\/>/g, ''));
          modified = true;
        }
      } else if (name.startsWith('xl/worksheets/sheet') && name.endsWith('.xml')) {
        const xml = await zip.file(name).async('string');
        if (xml.includes('<drawing')) {
          zip.file(name, xml.replace(/<drawing\b[^>]*\/>/g, ''));
          modified = true;
        }
      }
    }
    return modified ? await zip.generateAsync({ type: 'nodebuffer' }) : buffer;
  } catch {
    return buffer;
  }
}

const AJI_ELIGIBLE_CEGS = new Set([
  'UHE.PH.SP.001120-7.01', // Ilha Solteira
  'UHE.PH.SP.001282-3.01'  // Jupiá
]);

const VALID_AJI_STATUS = new Set([
  'PENDENTE', 'PROJETADO_IPCA', 'PROJETADO_FCST', 'HOMOLOGADO_CORP',
  'HOMOLOGADO', 'HISTORICO_CORP', 'HOMOLOGADO_CARENCIA'
]);

function unwrapCellValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if (Object.prototype.hasOwnProperty.call(value, 'result')) return unwrapCellValue(value.result);
    if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || '').join('');
    if (typeof value.text === 'string') return value.text;
  }
  return value;
}

function asTrimmedString(value) {
  const raw = unwrapCellValue(value);
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  return text === '' ? null : text;
}

function asNullableNumber(value) {
  const raw = unwrapCellValue(value);
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function asIsoDate(value) {
  const raw = unwrapCellValue(value);
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const text = String(raw).trim();
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const ymMatch = text.match(/^(\d{4})-(\d{2})$/);
  if (ymMatch) return `${ymMatch[1]}-${ymMatch[2]}-01`;
  const brMatch = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brMatch) return `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  return null;
}

function asBooleanFlag(value) {
  const raw = unwrapCellValue(value);
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const text = String(raw || '').trim().toUpperCase();
  return text === 'SIM' || text === '1' || text === 'TRUE' || text === 'S';
}

function findHeaderRow(sheet, requiredHeaders) {
  let foundRow = -1;
  let colMap = {};
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (foundRow !== -1) return;
    const map = {};
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = asTrimmedString(cell.value);
      if (text) map[text.toLowerCase()] = colNumber;
    });
    if (requiredHeaders.every((header) => map[header.toLowerCase()])) {
      foundRow = rowNumber;
      colMap = map;
    }
  });
  return { headerRow: foundRow, colMap };
}

function readCell(row, colMap, name) {
  const col = colMap[name.toLowerCase()];
  if (!col) return null;
  return row.getCell(col).value;
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function parseFinancialWorkbookBuffer(buffer) {
  const hash = sha256Hex(buffer);
  const workbook = new ExcelJS.Workbook();
  const cleanBuffer = await sanitizeWorkbookForExcelJs(buffer);
  await workbook.xlsx.load(cleanBuffer);

  const errors = [];
  const warnings = [];
  const ajiCiclos = [];

  const ajiSheet = workbook.getWorksheet('AjI_Ciclos');
  if (!ajiSheet) {
    errors.push('Aba AjI_Ciclos não encontrada na planilha.');
  } else {
    const { headerRow, colMap } = findHeaderRow(ajiSheet, ['cod_ceg', 'ciclo_inicio', 'ciclo_fim', 'corte_idv', 'gag_brl_ano', 'status']);
    if (headerRow === -1) {
      errors.push('Aba AjI_Ciclos não possui cabeçalho esperado.');
    } else {
      const seenAji = new Set();
      ajiSheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber <= headerRow) return;
        const cod_ceg = asTrimmedString(readCell(row, colMap, 'cod_ceg'));
        const ciclo_inicio = asIsoDate(readCell(row, colMap, 'ciclo_inicio'));
        if (!cod_ceg || !ciclo_inicio) return;
        const versao = asNullableNumber(readCell(row, colMap, 'versao')) || 1;
        const key = `${cod_ceg}|${ciclo_inicio}|${versao}`;
        if (seenAji.has(key)) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: chave duplicada (${key}).`);
          return;
        }
        seenAji.add(key);

        const ciclo_fim = asIsoDate(readCell(row, colMap, 'ciclo_fim'));
        const corte_idv = asIsoDate(readCell(row, colMap, 'corte_idv'));
        const teif_ref_aji = asNullableNumber(readCell(row, colMap, 'teif_ref_aji'));
        const ip_ref_aji = asNullableNumber(readCell(row, colMap, 'ip_ref_aji'));
        const gag_brl_ano = asNullableNumber(readCell(row, colMap, 'gag_brl_ano'));
        const status = (asTrimmedString(readCell(row, colMap, 'status')) || '').toUpperCase();

        if (!AJI_ELIGIBLE_CEGS.has(cod_ceg)) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: CEG ${cod_ceg} não é elegível ao AjI (apenas Ilha Solteira e Jupiá).`);
        }
        if (!ciclo_fim || ciclo_fim <= ciclo_inicio) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: ciclo_fim inválido.`);
        }
        if (!corte_idv || corte_idv >= ciclo_inicio) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: corte_idv deve ser anterior a ciclo_inicio.`);
        }
        if (!VALID_AJI_STATUS.has(status)) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: status inválido (${status}).`);
        }
        if (gag_brl_ano === null || gag_brl_ano < 0) {
          errors.push(`AjI_Ciclos linha ${rowNumber}: gag_brl_ano inválido.`);
        }

        ajiCiclos.push({
          cod_ceg,
          ciclo_inicio,
          ciclo_fim,
          corte_idv,
          teif_ref_aji: teif_ref_aji ?? 0.02533,
          ip_ref_aji: ip_ref_aji ?? 0.08091,
          gag_brl_ano,
          aji_referencia_brl: asNullableNumber(readCell(row, colMap, 'aji_referencia_brl')),
          fator_aji_esperado: asNullableNumber(readCell(row, colMap, 'fator_aji_esperado')),
          ipca_tabela_ref: asNullableNumber(readCell(row, colMap, 'ipca_tabela_ref')),
          status,
          fonte_gag_aji: asTrimmedString(readCell(row, colMap, 'fonte_gag_aji')),
          fonte_ref: asTrimmedString(readCell(row, colMap, 'fonte_ref')),
          ato_versao: asTrimmedString(readCell(row, colMap, 'ato_versao')),
          observacao: asTrimmedString(readCell(row, colMap, 'observacao')),
          versao,
          is_ativo: readCell(row, colMap, 'ativo') === null ? true : asBooleanFlag(readCell(row, colMap, 'ativo'))
        });
      });
    }
  }

  return {
    hash_carga: hash,
    valid: errors.length === 0,
    errors,
    warnings,
    summary: {
      ajiCiclos: ajiCiclos.length
    },
    data: {
      ajiCiclos
    }
  };
}

async function importFinancialSeedToSql(pool, parsed, { actor = 'SEED_CLI', motivo = 'Carga AjI_Ciclos' } = {}) {
  if (!parsed || !parsed.valid) {
    const err = new Error(`Importação bloqueada por erros de validação: ${(parsed?.errors || []).join('; ')}`);
    err.statusCode = 400;
    err.details = parsed?.errors || [];
    throw err;
  }

  const transaction = pool.transaction();
  let rolledBack = false;
  transaction.on('rollback', () => { rolledBack = true; });
  await transaction.begin();

  const counts = { ajiInserted: 0 };

  try {
    for (const row of parsed.data.ajiCiclos) {
      const res = await transaction.request()
        .input('cod_ceg', sql.VarChar(40), row.cod_ceg)
        .input('ciclo_inicio', sql.Date, row.ciclo_inicio)
        .input('ciclo_fim', sql.Date, row.ciclo_fim)
        .input('corte_idv', sql.Date, row.corte_idv)
        .input('teif_ref_aji', sql.Decimal(10, 7), row.teif_ref_aji)
        .input('ip_ref_aji', sql.Decimal(10, 7), row.ip_ref_aji)
        .input('gag_brl_ano', sql.Decimal(18, 2), row.gag_brl_ano)
        .input('aji_referencia_brl', sql.Decimal(18, 2), row.aji_referencia_brl)
        .input('fator_aji_esperado', sql.Decimal(10, 6), row.fator_aji_esperado)
        .input('ipca_tabela_ref', sql.Decimal(10, 6), row.ipca_tabela_ref)
        .input('status', sql.VarChar(40), row.status)
        .input('fonte_gag_aji', sql.VarChar(40), row.fonte_gag_aji)
        .input('fonte_ref', sql.VarChar(40), row.fonte_ref)
        .input('ato_versao', sql.NVarChar(200), row.ato_versao)
        .input('observacao', sql.NVarChar(1000), row.observacao)
        .input('versao', sql.Int, row.versao)
        .input('is_ativo', sql.Bit, row.is_ativo ? 1 : 0)
        .input('motivo', sql.NVarChar(500), motivo)
        .input('updated_by', sql.NVarChar(120), actor)
        .query(`
          IF NOT EXISTS (
            SELECT 1 FROM dbo.fin_aji_ciclos
            WHERE cod_ceg = @cod_ceg AND ciclo_inicio = @ciclo_inicio AND versao = @versao
          )
          BEGIN
            INSERT INTO dbo.fin_aji_ciclos (
              cod_ceg, ciclo_inicio, ciclo_fim, corte_idv, teif_ref_aji, ip_ref_aji,
              gag_brl_ano, aji_referencia_brl, fator_aji_esperado, ipca_tabela_ref,
              status, fonte_gag_aji, fonte_ref, ato_versao, observacao, versao,
              is_ativo, motivo_alteracao, updated_by
            ) VALUES (
              @cod_ceg, @ciclo_inicio, @ciclo_fim, @corte_idv, @teif_ref_aji, @ip_ref_aji,
              @gag_brl_ano, @aji_referencia_brl, @fator_aji_esperado, @ipca_tabela_ref,
              @status, @fonte_gag_aji, @fonte_ref, @ato_versao, @observacao, @versao,
              @is_ativo, @motivo, @updated_by
            );
            SELECT 1 AS inserted;
          END
          ELSE SELECT 0 AS inserted;
        `);
      if (res.recordset?.[0]?.inserted) counts.ajiInserted++;
    }

    await transaction.request()
      .input('tabela', sql.VarChar(80), 'IMPORTACAO_LOTE')
      .input('chave', sql.NVarChar(240), parsed.hash_carga)
      .input('campo', sql.VarChar(80), 'seed_aji_xlsx')
      .input('valor_novo', sql.NVarChar(sql.MAX), JSON.stringify(counts))
      .input('motivo', sql.NVarChar(500), motivo)
      .input('usuario', sql.NVarChar(120), actor)
      .query(`
        INSERT INTO dbo.fin_auditoria_alteracoes (
          tabela, registro_chave, campo, valor_anterior, valor_novo, motivo_ato, usuario
        ) VALUES (
          @tabela, @chave, @campo, NULL, @valor_novo, @motivo, @usuario
        );
      `);

    await transaction.commit();
    clearFidCaches();
    return {
      hash_carga: parsed.hash_carga,
      counts,
      warnings: parsed.warnings
    };
  } catch (error) {
    if (!rolledBack) await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  AJI_ELIGIBLE_CEGS,
  VALID_AJI_STATUS,
  parseFinancialWorkbookBuffer,
  importFinancialSeedToSql
};
