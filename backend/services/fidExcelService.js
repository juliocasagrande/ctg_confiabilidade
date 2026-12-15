/**
 * Serviço de exportação e importação Excel (.xlsx) para a Tabela de Manutenções
 * Previstas do Simulador FID, com colunas separadas por tipo de hora
 * (HDP, HDF, HEDP, HEDF, HRD, HDCE) agrupadas por Usina, UG e período (Início/Término),
 * mantendo compatibilidade na importação com o formato legado (Parâmetro ONS).
 */

const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { SaxesParser } = require('saxes');
const { LIMITS, validateWorkbookArchive, withWorkbookSlot } = require('./workbookSafety');
const { CLASSIFICADORES_ONS } = require('./onsMaintenanceEngine');

const DEFAULT_CLS_MAP = new Map(
  (CLASSIFICADORES_ONS || []).map((c) => [String(c.codigo || '').trim().toUpperCase(), c])
);

const PARAMETROS_ONS = ['HDP', 'HDF', 'HEDP', 'HEDF'];
const CAMPOS_EXPURGO = ['HRD', 'HDCE'];
const CAMPOS_HORAS = ['HDP', 'HDF', 'HEDP', 'HEDF', 'HRD', 'HDCE'];
const OPCOES_RETORNO = ['Não (24h)', 'Sim (12h)'];

function roundHours(value) {
  const num = Number(Number(value).toFixed(6));
  return Object.is(num, -0) ? 0 : num;
}

function normalizeHeader(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sanitizeSheetName(name) {
  const cleaned = String(name || 'Manutencoes')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'Manutencoes').slice(0, 31);
}

function formatUgLabel(ug) {
  if (ug === 'ALL' || ug === null || ug === undefined || String(ug).toUpperCase() === 'ALL') {
    return 'Todas UGs';
  }
  const n = Number(ug);
  if (Number.isInteger(n) && n > 0) {
    return `UG-${String(n).padStart(2, '0')}`;
  }
  return String(ug);
}

function parseIsoToUtcDate(isoStr) {
  const s = String(isoStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

// cell.value do ExcelJS omite resultados de fórmula iguais a zero.
function readCellValue(cell) {
  return cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
}

function extractCellPrimitive(cellValue) {
  if (cellValue === null || cellValue === undefined) return null;
  if (cellValue instanceof Date) return cellValue;
  if (typeof cellValue === 'object') {
    if ('result' in cellValue && cellValue.result !== undefined) return cellValue.result;
    if (Array.isArray(cellValue.richText)) return cellValue.richText.map((r) => r.text || '').join('');
    if ('text' in cellValue) return cellValue.text;
    return null;
  }
  return cellValue;
}

function parseExcelDateToIso(rawValue) {
  const val = extractCellPrimitive(rawValue);
  if (val === null || val === undefined || val === '') return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && Number.isFinite(val) && val > 20000 && val < 100000) {
    // Excel serial date (epoch 1899-12-30)
    const utcMs = Math.round((val - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const valid = parseIsoToUtcDate(s.slice(0, 10));
    return valid ? valid.toISOString().slice(0, 10) : '';
  }
  const br = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (br) {
    const iso = `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
    const valid = parseIsoToUtcDate(iso);
    return valid ? valid.toISOString().slice(0, 10) : '';
  }
  return '';
}

function parseExcelNumber(rawValue) {
  const val = extractCellPrimitive(rawValue);
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const s = String(val).trim().replace(/\s/g, '');
  if (!s) return null;
  const norm = s.includes(',') && s.includes('.')
    ? s.replace(/\./g, '').replace(',', '.')
    : s.replace(',', '.');
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

function buildClassificationMap(classificacoesOns = []) {
  const map = new Map(DEFAULT_CLS_MAP);
  for (const c of (classificacoesOns || [])) {
    const code = String(c?.codigo || '').trim().toUpperCase();
    if (!code) continue;
    map.set(code, { ...(map.get(code) || {}), ...c, codigo: code });
  }
  return map;
}

function resolveEventHours(ev, clsMap, aplicarExpurgos = true) {
  const campoRaw = String(ev?.campo_impacto || '').trim().toUpperCase();
  const campo = PARAMETROS_ONS.includes(campoRaw) ? campoRaw : 'HDP';
  const clsCode = String(ev?.classificacao || 'GUM').trim().toUpperCase() || 'GUM';
  const clsInfo = clsMap.get(clsCode) || null;
  const dIni = parseIsoToUtcDate(ev?.data_inicio);
  const dFim = parseIsoToUtcDate(ev?.data_fim || ev?.data_inicio);
  const hasCustomBruto = ev?.horas_brutas !== ''
    && ev?.horas_brutas !== null
    && ev?.horas_brutas !== undefined
    && Number.isFinite(Number(ev.horas_brutas));
  const days = dIni && dFim && dFim >= dIni
    ? Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1
    : 0;
  const bruto = hasCustomBruto
    ? Math.max(0, Number(ev.horas_brutas))
    : days * (ev?.retorno_diario ? 12 : 24);
  const explicitZero = hasCustomBruto && bruto === 0;

  const rawDest = String(ev?.destino_expurgo || '').trim().toUpperCase();
  const destinoExpurgo = CAMPOS_EXPURGO.includes(rawDest)
    ? rawDest
    : (clsInfo?.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD');

  let expurgo = 0;
  if (aplicarExpurgos !== false && ev?.aplicar_expurgos !== false) {
    const expRaw = Math.max(0, Number(ev?.expurgo_horas) || 0);
    if (expRaw > 0) {
      expurgo = Math.min(bruto, expRaw);
    } else if (clsInfo?.expurgo_integral && ev?.expurgada !== false) {
      expurgo = bruto;
    }
  }
  const liquido = Math.max(0, bruto - expurgo);
  return {
    campo,
    clsCode,
    dIni,
    dFim,
    liquido: roundHours(liquido),
    expurgo: roundHours(expurgo),
    destinoExpurgo,
    explicitZero
  };
}

function groupEventsForWorkbook(events, {
  plantName,
  tipoFiltro = '',
  clsMap,
  aplicarExpurgos = true
}) {
  const groups = new Map();
  const ordered = [];

  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx];
    if (!ev) continue;
    const usinaName = String(ev.usina || plantName).trim() || plantName;
    const ugLabel = formatUgLabel(ev.ug);
    const iniIso = parseExcelDateToIso(ev.data_inicio);
    const fimIso = parseExcelDateToIso(ev.data_fim || ev.data_inicio) || iniIso;
    const key = iniIso
      ? `${usinaName.toUpperCase()}|${ugLabel}|${iniIso}|${fimIso}`
      : `__row_${idx}`;

    const resolved = resolveEventHours(ev, clsMap, aplicarExpurgos);
    let group = groups.get(key);
    if (!group) {
      group = {
        usina: usinaName,
        ugLabel,
        dIni: resolved.dIni,
        dFim: resolved.dFim,
        tipos: [],
        classificacoes: [],
        retornoAllTrue: Boolean(ev.retorno_diario),
        hours: { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 },
        explicitZeroCampos: new Set(),
        descricoes: [],
        origens: [],
        hasSimulated: false
      };
      groups.set(key, group);
      ordered.push(group);
    } else {
      group.retornoAllTrue = group.retornoAllTrue && Boolean(ev.retorno_diario);
    }

    if (resolved.liquido > 0) {
      group.hours[resolved.campo] = roundHours(group.hours[resolved.campo] + resolved.liquido);
    }
    if (resolved.expurgo > 0) {
      group.hours[resolved.destinoExpurgo] = roundHours(group.hours[resolved.destinoExpurgo] + resolved.expurgo);
    }
    if (resolved.explicitZero) {
      group.explicitZeroCampos.add(resolved.campo);
    }

    const tipoCode = String(ev.tipo_codigo || ev.tipo_manut || tipoFiltro || '').trim().toUpperCase();
    if (tipoCode && !group.tipos.includes(tipoCode)) group.tipos.push(tipoCode);

    if (resolved.clsCode && !group.classificacoes.includes(resolved.clsCode)) {
      group.classificacoes.push(resolved.clsCode);
    }

    const desc = String(ev.descricao || '').trim();
    if (desc && !group.descricoes.includes(desc)) group.descricoes.push(desc);

    const orig = String(ev.origem || 'Plano Oficial').trim();
    if (orig && !group.origens.includes(orig)) group.origens.push(orig);
    if (orig.toLowerCase().startsWith('simulado')) group.hasSimulated = true;
  }

  return ordered.map((group) => {
    const nonParamTipos = group.tipos.filter((t) => !PARAMETROS_ONS.includes(t));
    const tipoLista = nonParamTipos.length ? nonParamTipos : group.tipos;
    const tipoLabel = tipoLista.join(' / ') || null;

    const expurgoCls = group.classificacoes.find((c) => Boolean(clsMap.get(c)?.destino_expurgo));
    const clsLabel = expurgoCls || group.classificacoes[0] || 'GUM';

    const totalHours = CAMPOS_HORAS.reduce((acc, campo) => acc + group.hours[campo], 0);
    const cellHours = {};
    for (const campo of CAMPOS_HORAS) {
      if (group.hours[campo] > 0) {
        cellHours[campo] = group.hours[campo];
      } else if (totalHours === 0 && group.explicitZeroCampos.has(campo)) {
        cellHours[campo] = 0;
      } else {
        cellHours[campo] = null;
      }
    }

    return {
      usina: group.usina,
      ugLabel: group.ugLabel,
      tipoLabel,
      clsLabel,
      dIni: group.dIni,
      dFim: group.dFim,
      retornoLabel: group.retornoAllTrue ? 'Sim (12h)' : 'Não (24h)',
      hours: cellHours,
      descricao: group.descricoes.join(' | ').slice(0, 200) || null,
      origem: group.origens.join(' + ') || 'Plano Oficial',
      hasSimulated: group.hasSimulated
    };
  });
}

/**
 * Gera um buffer .xlsx com colunas separadas por tipo de hora (HDP, HDF, HEDP, HEDF, HRD, HDCE),
 * agrupando eventos por Usina, UG e período (Início/Término), com aba oculta "Listas" para Data Validation.
 */
async function buildWorkbook({
  usina,
  ugs = [],
  tiposManutencao = [],
  classificacoesOns = [],
  tipoFiltro = '',
  events = [],
  includeOrigin = false,
  aplicarExpurgos = true,
  subtitle = ''
} = {}) {
  if (!Array.isArray(events) || events.length > LIMITS.events) {
    throw Object.assign(new Error(`A exportação aceita no máximo ${LIMITS.events} eventos.`), { statusCode: 413 });
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CTG Brasil — Simulador FID';
  wb.created = new Date();

  const plantName = usina?.usina || usina?.shortName || 'Usina';
  const plantSigla = usina?.sigla || '';
  const sheetTitle = sanitizeSheetName(tipoFiltro ? `${tipoFiltro} ${plantName}` : `${plantName}`);
  const ws = wb.addWorksheet(sheetTitle, {
    views: [{ state: 'frozen', ySplit: 8, showGridLines: true }]
  });

  const clsMap = buildClassificationMap(classificacoesOns);
  const groupedRows = groupEventsForWorkbook(events, {
    plantName,
    tipoFiltro,
    clsMap,
    aplicarExpurgos
  });

  // Aba oculta com listas de opções para Data Validation (evita limite de 255 chars do Excel)
  const wsLists = wb.addWorksheet('Listas', { state: 'veryHidden' });
  const ugOptions = [
    ...ugs.map((g) => formatUgLabel(g.ug)),
    'Todas UGs'
  ];
  const tipoOptionsSet = new Set();
  for (const t of tiposManutencao) {
    const code = String(t.code || t.TIPO || t || '').trim().toUpperCase();
    if (code) tipoOptionsSet.add(code);
  }
  for (const ev of events) {
    const code = String(ev.tipo_codigo || ev.tipo_manut || '').trim().toUpperCase();
    if (code) tipoOptionsSet.add(code);
  }
  if (!tipoOptionsSet.size) {
    ['MPP0', 'MPP1', 'MPP2', 'MOD', 'OUTROS'].forEach((c) => tipoOptionsSet.add(c));
  }
  const tipoOptions = [...tipoOptionsSet];

  const clsOptions = classificacoesOns
    .filter((c) => c.aplica_uhe !== false)
    .map((c) => String(c.codigo || '').trim().toUpperCase())
    .filter(Boolean);
  if (!clsOptions.length) clsOptions.push('GUM', 'GIS', 'GIM', 'GMT', 'GIC', 'GRE', 'GHN', 'GRB');

  wsLists.getRow(1).values = ['UG', 'Tipo', 'Classif_ONS', 'Retorno_Diario', 'Usina'];
  const maxListLen = Math.max(ugOptions.length, tipoOptions.length, clsOptions.length, OPCOES_RETORNO.length, 1);
  for (let i = 0; i < maxListLen; i += 1) {
    wsLists.getRow(i + 2).values = [
      ugOptions[i] ?? null,
      tipoOptions[i] ?? null,
      clsOptions[i] ?? null,
      OPCOES_RETORNO[i] ?? null,
      i === 0 ? plantName : null
    ];
  }

  const dataStartRow = 9;
  const templateExtraRows = includeOrigin ? 0 : 40;
  const totalDataRows = Math.max(groupedRows.length, 1) + templateExtraRows;
  const dataEndRow = dataStartRow + totalDataRows - 1;

  // Cabeçalho executivo (linhas 2-7)
  ws.getCell('A2').value = includeOrigin
    ? 'Tabela Completa de Manutenções (Plano Oficial + Cenário Simulado)'
    : 'Catálogo de Intervenções Programadas';
  ws.getCell('A2').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FF123A5A' } };

  const filtroLabel = tipoFiltro ? `Tipo: ${tipoFiltro}` : 'Todos os tipos';
  ws.getCell('A3').value = subtitle
    || `UHE ${plantName}${plantSigla ? ` (${plantSigla})` : ''} · ${filtroLabel} · Simulador FID (horas por parâmetro ONS)`;
  ws.getCell('A3').font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };

  const kpiLabels = [
    ['A5', 'Intervenções', 'left'],
    ['E5', 'Total horas (h)', 'left'],
    ['I5', 'HDP (h)', 'right'],
    ['J5', 'HDF (h)', 'right'],
    ['K5', 'HEDP (h)', 'right'],
    ['L5', 'HEDF (h)', 'right'],
    ['M5', 'HRD (h)', 'right'],
    ['N5', 'HDCE (h)', 'right']
  ];
  kpiLabels.forEach(([addr, text, align]) => {
    const cell = ws.getCell(addr);
    cell.value = text;
    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };
    cell.alignment = { horizontal: align };
  });

  const kpiFormulas = [
    ['A6', `SUBTOTAL(103,B${dataStartRow}:B${dataEndRow})`, '0', 14, 'left'],
    ['E6', 'SUM(I6:N6)', '#,##0.00####', 14, 'left'],
    ['I6', `SUBTOTAL(109,I${dataStartRow}:I${dataEndRow})`, '#,##0.00####', 12, 'right'],
    ['J6', `SUBTOTAL(109,J${dataStartRow}:J${dataEndRow})`, '#,##0.00####', 12, 'right'],
    ['K6', `SUBTOTAL(109,K${dataStartRow}:K${dataEndRow})`, '#,##0.00####', 12, 'right'],
    ['L6', `SUBTOTAL(109,L${dataStartRow}:L${dataEndRow})`, '#,##0.00####', 12, 'right'],
    ['M6', `SUBTOTAL(109,M${dataStartRow}:M${dataEndRow})`, '#,##0.00####', 12, 'right'],
    ['N6', `SUBTOTAL(109,N${dataStartRow}:N${dataEndRow})`, '#,##0.00####', 12, 'right']
  ];
  kpiFormulas.forEach(([addr, formula, numFmt, size, align]) => {
    const cell = ws.getCell(addr);
    cell.value = { formula };
    cell.font = { name: 'Arial', size, bold: true, color: { argb: 'FF123A5A' } };
    cell.numFmt = numFmt;
    cell.alignment = { horizontal: align };
  });

  ws.getCell('A7').value = 'Fonte · Simulador FID / Base ONS RO-AO.BR.04 · Informe as horas nas colunas HDP, HDF, HEDP, HEDF, HRD e HDCE (todas em branco = HDP automático pela duração).';
  ws.getCell('A7').font = { name: 'Arial', size: 9.5, italic: true, color: { argb: 'FF475B70' } };

  // Cabeçalho da tabela (linha 8)
  const headers = [
    'Usina',
    'UG',
    'Tipo',
    'Classif.',
    'Início',
    'Término',
    'Dias',
    'Ret. diário',
    'HDP (h)',
    'HDF (h)',
    'HEDP (h)',
    'HEDF (h)',
    'HRD (h)',
    'HDCE (h)',
    'Descrição',
    ...(includeOrigin ? ['Origem'] : [])
  ];
  const lastColIndex = headers.length;
  const lastColLetter = includeOrigin ? 'P' : 'O';
  const headerRow = ws.getRow(8);
  headerRow.height = 24;
  headers.forEach((title, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = title;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF123A5A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0F6' } };
    cell.alignment = { vertical: 'middle', horizontal: idx === 6 || (idx >= 8 && idx <= 13) ? 'right' : 'left' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFC8D6E5' } },
      bottom: { style: 'medium', color: { argb: 'FF123A5A' } }
    };
  });

  ws.autoFilter = { from: 'A8', to: `${lastColLetter}${dataEndRow}` };

  // Preenchimento das linhas de dados + linhas modelo prontas para digitação
  const thinBorder = {
    bottom: { style: 'hair', color: { argb: 'FFD9E2EC' } }
  };
  const fontNormal = { name: 'Arial', size: 10, color: { argb: 'FF152D42' } };
  const fontSim = { name: 'Arial', size: 10, color: { argb: 'FF0B4F6C' } };
  const fillSim = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF6FC' } };
  const fillZebra = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7FAFC' } };

  for (let i = 0; i < totalDataRows; i += 1) {
    const rowNum = dataStartRow + i;
    const item = groupedRows[i] || null;
    const row = ws.getRow(rowNum);
    row.height = 20;

    if (item) {
      row.getCell(1).value = item.usina;
      row.getCell(2).value = item.ugLabel;
      row.getCell(3).value = item.tipoLabel;
      row.getCell(4).value = item.clsLabel;
      row.getCell(5).value = item.dIni;
      row.getCell(6).value = item.dFim;
      row.getCell(7).value = { formula: `IF(AND(E${rowNum}<>"",F${rowNum}<>""),F${rowNum}-E${rowNum}+1,"")` };
      row.getCell(8).value = item.retornoLabel;
      row.getCell(9).value = item.hours.HDP;
      row.getCell(10).value = item.hours.HDF;
      row.getCell(11).value = item.hours.HEDP;
      row.getCell(12).value = item.hours.HEDF;
      row.getCell(13).value = item.hours.HRD;
      row.getCell(14).value = item.hours.HDCE;
      row.getCell(15).value = item.descricao;
      if (includeOrigin) {
        row.getCell(16).value = item.origem;
      }
    } else {
      // Linha em branco pronta com fórmulas automáticas (referencia célula segura em Listas)
      row.getCell(1).value = { formula: `IF(B${rowNum}="","",'Listas'!$E$2)` };
      row.getCell(7).value = { formula: `IF(AND(E${rowNum}<>"",F${rowNum}<>""),F${rowNum}-E${rowNum}+1,"")` };
    }

    const isSimulatedRow = includeOrigin && item && item.hasSimulated;
    const rowFont = isSimulatedRow ? fontSim : fontNormal;
    const rowFill = isSimulatedRow ? fillSim : (i % 2 === 1 && item ? fillZebra : null);
    for (let c = 1; c <= lastColIndex; c += 1) {
      const cell = row.getCell(c);
      cell.font = rowFont;
      cell.border = thinBorder;
      if (rowFill) cell.fill = rowFill;
      if (c === 5 || c === 6) cell.numFmt = 'dd/mm/yyyy';
      if (c === 7) cell.numFmt = '0';
      if (c >= 9 && c <= 14) cell.numFmt = '#,##0.00####';
    }
  }

  // Seletores (Data Validation) por intervalo de coluna (4 regras em vez de 4*N células)
  ws.dataValidations.add(`B${dataStartRow}:B${dataEndRow}`, {
    type: 'list',
    allowBlank: true,
    formulae: [`'Listas'!$A$2:$A$${ugOptions.length + 1}`],
    showErrorMessage: true,
    errorTitle: 'UG inválida',
    error: 'Selecione uma UG válida da lista desta usina.'
  });
  ws.dataValidations.add(`C${dataStartRow}:C${dataEndRow}`, {
    type: 'list',
    allowBlank: true,
    formulae: [`'Listas'!$B$2:$B$${tipoOptions.length + 1}`]
  });
  ws.dataValidations.add(`D${dataStartRow}:D${dataEndRow}`, {
    type: 'list',
    allowBlank: true,
    formulae: [`'Listas'!$C$2:$C$${clsOptions.length + 1}`],
    showErrorMessage: true,
    errorTitle: 'Classificador ONS inválido',
    error: 'Selecione um classificador ONS da lista (ex.: GUM, GIS, GIM, GMT, GIC).'
  });
  ws.dataValidations.add(`H${dataStartRow}:H${dataEndRow}`, {
    type: 'list',
    allowBlank: true,
    formulae: [`'Listas'!$D$2:$D$${OPCOES_RETORNO.length + 1}`]
  });

  // Larguras das colunas
  const widths = [16, 12, 11, 11, 13, 13, 8, 13, 14, 14, 14, 14, 14, 14, 30, ...(includeOrigin ? [22] : [])];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

const MAX_PROJECTION_EXPORT_ROWS = 1200;
const MONTH_LABELS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function formatMonthBr(ym) {
  const raw = String(ym || '').trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})/);
  if (isoMatch) return `${isoMatch[2]}/${isoMatch[1]}`;
  const brMatch = raw.match(/^(\d{2})\/(\d{4})$/);
  if (brMatch) return raw;
  return '—';
}

function parseYearMonth(ym) {
  const raw = String(ym || '').trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    if (Number.isInteger(year) && month >= 1 && month <= 12) return { year, month };
  }
  const brMatch = raw.match(/^(\d{2})\/(\d{4})$/);
  if (brMatch) {
    const month = Number(brMatch[1]);
    const year = Number(brMatch[2]);
    if (Number.isInteger(year) && month >= 1 && month <= 12) return { year, month };
  }
  return null;
}

function roundSixDecimals(value) {
  return roundHours(value);
}

function sanitizeBannerText(text) {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^[=+\-@]+/, '')
    .trim()
    .slice(0, 240);
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Gera planilha Excel (.xlsx) da tabela "Projeção Mensal Ponderada por Potência"
 * com formatação visual espelhada na aplicação, 6 casas decimais em TEIFa, TEIP, IDs e FIDs,
 * e segunda aba com a matriz anual (Ano × Mês) do ID Verificado por Competência.
 */
async function buildProjectionWorkbook({
  usina,
  subtitle = '',
  rows = []
} = {}) {
  if (!Array.isArray(rows) || !rows.length) {
    throw Object.assign(new Error('Nenhuma linha de projeção mensal informada para exportação.'), { statusCode: 400 });
  }
  if (rows.length > MAX_PROJECTION_EXPORT_ROWS) {
    throw Object.assign(
      new Error(`A exportação da projeção aceita no máximo ${MAX_PROJECTION_EXPORT_ROWS} meses.`),
      { statusCode: 413 }
    );
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'CTG Brasil — Simulador FID';
  wb.created = new Date();

  const plantName = usina?.usina || usina?.shortName || 'Usina';
  const plantSigla = usina?.sigla || '';
  const sheetTitle = sanitizeSheetName(`Projeção FID ${plantSigla || plantName}`);
  const headerRowNum = 6;
  const dataStartRow = headerRowNum + 1;
  const dataEndRow = dataStartRow + rows.length - 1;

  const ws = wb.addWorksheet(sheetTitle, {
    views: [{ state: 'frozen', ySplit: headerRowNum, showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${headerRowNum}:${headerRowNum}`
    }
  });

  ws.getRow(1).height = 8;
  ws.getRow(2).height = 16;
  ws.getRow(3).height = 24;
  ws.getRow(4).height = 18;
  ws.getRow(5).height = 8;

  ws.getCell('A2').value = 'PROJEÇÃO MENSAL PONDERADA POR POTÊNCIA';
  ws.getCell('A2').font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FF00589C' } };

  ws.getCell('A3').value = 'Resultado Mês a Mês da Janela Móvel de 60 Meses';
  ws.getCell('A3').font = { name: 'Arial', size: 15, bold: true, color: { argb: 'FF123A5A' } };

  const defaultSubtitle = `UHE ${plantName}${plantSigla ? ` (${plantSigla})` : ''} · ${rows.length} ${rows.length === 1 ? 'mês' : 'meses'} · Regulação ANEEL REN 1.033/2022`;
  ws.getCell('A4').value = sanitizeBannerText(subtitle) || defaultSubtitle;
  ws.getCell('A4').font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };

  const headers = [
    'COMPETÊNCIA',
    'MÊS CONTÁBIL',
    'JANELA 60M',
    'MÊS SAINDO (-60M)',
    'HDP MÊS (H)',
    'EXPURGO ONS (H)',
    'SIMULADO (H)',
    'TEIFA (%)',
    'TEIP (%)',
    'ID VERIF. (%)',
    'ID REF (%)',
    'FID BRUTO',
    'FID MRA'
  ];

  const headerRow = ws.getRow(headerRowNum);
  headerRow.height = 26;
  headers.forEach((title, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = title;
    cell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FF334E68' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF4F8' } };
    cell.alignment = { vertical: 'middle', horizontal: idx >= 4 ? 'right' : 'left' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD9E2EC' } },
      bottom: { style: 'medium', color: { argb: 'FFCBD5E1' } }
    };
  });

  ws.autoFilter = { from: `A${headerRowNum}`, to: `M${dataEndRow}` };

  const rowBorder = {
    bottom: { style: 'thin', color: { argb: 'FFE6EDF3' } }
  };
  const fillWhite = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
  const fillAlert = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDF2F2' } };
  const fillBadgeOk = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4F5ED' } };
  const fillBadgeWarn = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1DF' } };
  const fillBadgeDanger = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDECEA' } };
  const fillBadgeNeutral = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

  const fontRegular = { name: 'Arial', size: 10, color: { argb: 'FF152D42' } };
  const fontBold = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF152D42' } };
  const fontMuted = { name: 'Arial', size: 10, color: { argb: 'FF52667A' } };
  const fontPos = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0B7A4B' } };
  const fontBadgeOk = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0B6E43' } };
  const fontBadgeWarn = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF9C560D' } };
  const fontBadgeDanger = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFB42318' } };
  const fontBadgeNeutral = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF475B70' } };
  const fontFidOk = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0B7A4B' } };
  const fontFidAlert = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFC9372C' } };

  rows.forEach((r, idx) => {
    const row = ws.getRow(dataStartRow + idx);
    row.height = 21;

    const comp = formatMonthBr(r.mes);
    const contabil = formatMonthBr(r.mes_referencia_contabil);
    const inicioHist = formatMonthBr(r.mes_inicio_historico);
    const janela = inicioHist !== '—' && comp !== '—' ? `${inicioHist}–${comp}` : '—';
    const saindo = formatMonthBr(r.mes_excluido);

    const hdpMes = roundHours(finiteOrNull(r.hdp_mes) ?? 0);
    const expMes = roundHours(finiteOrNull(r.expurgo_ons) ?? 0);
    const simMes = roundHours(finiteOrNull(r.simulado) ?? 0);
    const teifa = finiteOrNull(r.teifa);
    const teip = finiteOrNull(r.teip);
    const idVerif = finiteOrNull(r.id_verificado);
    const idRef = finiteOrNull(r.id_referencia);
    const fidBruto = finiteOrNull(r.fid_bruto);
    const fidMra = finiteOrNull(r.fid_mra);

    const isAlert = fidBruto !== null && fidBruto < 1;
    const baseFill = isAlert ? fillAlert : fillWhite;

    const values = [
      comp,
      contabil,
      janela,
      saindo,
      hdpMes,
      expMes,
      simMes,
      teifa,
      teip,
      idVerif,
      idRef,
      fidBruto,
      fidMra
    ];

    values.forEach((val, colIdx) => {
      const colNum = colIdx + 1;
      const cell = row.getCell(colNum);
      cell.value = val;
      cell.fill = baseFill;
      cell.border = rowBorder;
      cell.alignment = { vertical: 'middle', horizontal: colNum >= 5 ? 'right' : 'left' };
      cell.font = fontRegular;
    });

    row.getCell(1).font = fontBold;
    row.getCell(3).font = fontMuted;

    row.getCell(5).numFmt = '#,##0.0#####';
    row.getCell(6).numFmt = '#,##0.0#####';
    if (expMes > 0) row.getCell(6).font = fontPos;
    row.getCell(7).numFmt = '#,##0.0#####';

    row.getCell(8).numFmt = '0.000000%';
    row.getCell(9).numFmt = '0.000000%';
    row.getCell(10).numFmt = '0.000000%';
    row.getCell(10).font = fontBold;
    row.getCell(11).numFmt = '0.000000%';

    const fidBrutoCell = row.getCell(12);
    fidBrutoCell.numFmt = '0.000000';
    if (fidBruto === null) {
      fidBrutoCell.fill = fillBadgeNeutral;
      fidBrutoCell.font = fontBadgeNeutral;
    } else if (fidBruto >= 1) {
      fidBrutoCell.fill = fillBadgeOk;
      fidBrutoCell.font = fontBadgeOk;
    } else if (fidBruto >= 0.99) {
      fidBrutoCell.fill = fillBadgeWarn;
      fidBrutoCell.font = fontBadgeWarn;
    } else {
      fidBrutoCell.fill = fillBadgeDanger;
      fidBrutoCell.font = fontBadgeDanger;
    }

    const fidMraCell = row.getCell(13);
    fidMraCell.numFmt = '0.000000';
    fidMraCell.font = isAlert ? fontFidAlert : fontFidOk;
  });

  const widths = [15, 15, 19, 19, 15, 17, 15, 15, 15, 16, 15, 14, 14];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  // Segunda aba: Matriz Anual (Ano × Mês) de ID Verificado por Competência
  const matrixSheetTitle = sanitizeSheetName(`Matriz ID ${plantSigla || plantName}`);
  const wsMatrix = wb.addWorksheet(matrixSheetTitle, {
    views: [{ state: 'frozen', xSplit: 1, ySplit: headerRowNum, showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${headerRowNum}:${headerRowNum}`
    }
  });

  wsMatrix.getRow(1).height = 8;
  wsMatrix.getRow(2).height = 16;
  wsMatrix.getRow(3).height = 24;
  wsMatrix.getRow(4).height = 18;
  wsMatrix.getRow(5).height = 8;

  wsMatrix.getCell('A2').value = 'MATRIZ ANUAL DE ÍNDICE DE DISPONIBILIDADE (ID VERIFICADO)';
  wsMatrix.getCell('A2').font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FF00589C' } };

  wsMatrix.getCell('A3').value = 'ID Verificado por Competência (Ano × Mês)';
  wsMatrix.getCell('A3').font = { name: 'Arial', size: 15, bold: true, color: { argb: 'FF123A5A' } };

  wsMatrix.getCell('A4').value = sanitizeBannerText(subtitle) || defaultSubtitle;
  wsMatrix.getCell('A4').font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };

  const matrixHeaders = ['Ano', ...MONTH_LABELS_PT];
  const matrixHeaderRow = wsMatrix.getRow(headerRowNum);
  matrixHeaderRow.height = 26;
  matrixHeaders.forEach((title, idx) => {
    const cell = matrixHeaderRow.getCell(idx + 1);
    cell.value = title;
    cell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FF334E68' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF4F8' } };
    cell.alignment = { vertical: 'middle', horizontal: idx === 0 ? 'center' : 'right' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD9E2EC' } },
      bottom: { style: 'medium', color: { argb: 'FFCBD5E1' } }
    };
  });

  const matrixByYear = new Map();
  rows.forEach((r) => {
    const ym = parseYearMonth(r?.mes);
    if (!ym) return;
    if (!matrixByYear.has(ym.year)) {
      matrixByYear.set(ym.year, Array(12).fill(null));
    }
    const idVal = finiteOrNull(r?.id_verificado);
    matrixByYear.get(ym.year)[ym.month - 1] = idVal !== null ? roundSixDecimals(idVal) : null;
  });

  const years = [...matrixByYear.keys()].sort((a, b) => a - b);
  if (years.length > 0) {
    wsMatrix.autoFilter = { from: `A${headerRowNum}`, to: `M${dataStartRow + years.length - 1}` };
  }

  const fillMatrixZebra = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7FAFC' } };
  years.forEach((year, idx) => {
    const row = wsMatrix.getRow(dataStartRow + idx);
    row.height = 21;
    const rowFill = idx % 2 === 1 ? fillMatrixZebra : fillWhite;
    const monthValues = matrixByYear.get(year);

    const yearCell = row.getCell(1);
    yearCell.value = year;
    yearCell.numFmt = '0';
    yearCell.font = fontBold;
    yearCell.fill = rowFill;
    yearCell.border = rowBorder;
    yearCell.alignment = { vertical: 'middle', horizontal: 'center' };

    for (let m = 0; m < 12; m += 1) {
      const cell = row.getCell(m + 2);
      cell.value = monthValues[m];
      cell.numFmt = '0.0#####';
      cell.font = fontRegular;
      cell.fill = rowFill;
      cell.border = rowBorder;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    }
  });

  const matrixWidths = [10, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13, 13];
  matrixWidths.forEach((w, idx) => {
    wsMatrix.getColumn(idx + 1).width = w;
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * Nomes de filtros, impressão e intervalos são metadados; não são necessários
 * para ler as células. Remove-os antes do ExcelJS, que pode expandir seus intervalos.
 */
function stripWorkbookDefinedNames(xml) {
  const parser = new SaxesParser();
  const removed = [];
  let tagStart = 0;
  let ignoredStart = 0;
  let ignoredDepth = 0;
  parser.on('error', () => {
    throw Object.assign(new Error('Não foi possível ler os metadados da planilha XLSX.'), { statusCode: 400 });
  });
  parser.on('opentagstart', () => {
    // Este evento acontece antes dos atributos, inclusive quando contêm ">".
    tagStart = xml.lastIndexOf('<', parser.position - 1);
  });
  parser.on('opentag', node => {
    if (ignoredDepth) ignoredDepth += 1;
    else if (node.name.split(':').pop() === 'definedNames') {
      ignoredStart = tagStart;
      ignoredDepth = 1;
    }
  });
  parser.on('closetag', () => {
    if (ignoredDepth && --ignoredDepth === 0) removed.push([ignoredStart, parser.position]);
  });
  parser.write(xml).close();
  let result = '';
  let cursor = 0;
  for (const [start, end] of removed) {
    result += xml.slice(cursor, start);
    cursor = end;
  }
  return result + xml.slice(cursor);
}

async function prepareWorkbookForImport(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.endsWith('.xml') || !name.startsWith('xl/')) continue;
    let xml = await entry.async('string');
    const orig = xml;
    if (name === 'xl/workbook.xml') xml = stripWorkbookDefinedNames(xml);
    if (/<x:[a-zA-Z]/.test(xml)) {
      xml = xml
        .replace(/xmlns:x="http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main"/g, 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
        .replace(/<(\/?)x:/g, '<$1');
    }
    if (name.startsWith('xl/worksheets/') && /<tableParts[\s>]/.test(xml)) {
      xml = xml.replace(/<tableParts[\s\S]*?<\/tableParts>/g, '');
    }
    if (xml !== orig) {
      zip.file(name, xml);
      changed = true;
    }
  }
  return changed ? zip.generateAsync({ type: 'nodebuffer' }) : buffer;
}

/**
 * Lê um arquivo .xlsx enviado pelo usuário — tanto no formato com colunas
 * separadas por tipo de hora (HDP, HDF, HEDP, HEDF, HRD, HDCE) quanto no
 * formato legado (Parâmetro ONS + Bruto + Expurgo) — e converte para eventos.
 */
async function parseWorkbook(buffer, {
  ugs = [],
  classificacoesOns = []
} = {}) {
  await validateWorkbookArchive(buffer);
  const preparedBuffer = await prepareWorkbookForImport(buffer);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(preparedBuffer, { ignoreNodes: ['dataValidations', 'mergeCells', 'sheetViews'] });
  } catch {
    throw Object.assign(new Error('Não foi possível ler a planilha XLSX.'), { statusCode: 400 });
  }

  const ws = wb.worksheets.find((sheet) => sheet.state !== 'veryHidden' && sheet.state !== 'hidden' && normalizeHeader(sheet.name) !== 'listas')
    || wb.worksheets[0];
  if (!ws) {
    throw Object.assign(new Error('Planilha Excel sem abas legíveis.'), { statusCode: 400 });
  }

  // Localiza a linha de cabeçalho (procura entre as primeiras 15 linhas)
  let headerRowNumber = -1;
  let colMap = {};
  const maxScan = Math.min(ws.rowCount || 15, 15);
  for (let r = 1; r <= maxScan; r += 1) {
    const row = ws.getRow(r);
    const map = {};
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const h = normalizeHeader(extractCellPrimitive(readCellValue(cell)));
      if (!h) return;
      if (h === 'ug' || h === 'unidade' || h === 'unidade geradora') map.ug = colNumber;
      else if (h === 'tipo' || h === 'tipo manut' || h === 'tipo de manutencao' || h === 'tipo manutencao') map.tipo = colNumber;
      else if (h.startsWith('classif')) map.classificacao = colNumber;
      else if (h.startsWith('parametro') || h === 'campo' || h === 'campo impacto') map.campo = colNumber;
      else if (h === 'estagio') map.estagio = colNumber;
      else if (h === 'inicio' || h === 'data inicial' || h === 'data inicio') map.inicio = colNumber;
      else if (h === 'data' && !map.inicio) map.inicio = colNumber;
      else if (h === 'termino' || h === 'fim' || h === 'data final' || h === 'data fim') map.fim = colNumber;
      else if (h.startsWith('ret') || h.includes('retorno')) map.retorno = colNumber;
      else if (h.startsWith('bruto') || h.includes('horas brutas')) map.bruto = colNumber;
      else if (h.startsWith('expurgo')) map.expurgo = colNumber;
      else if (h.startsWith('destino')) map.destino = colNumber;
      else if (h.startsWith('desc')) map.descricao = colNumber;
      else if (h === 'usina' || h === 'uhe') map.usina = colNumber;
      else if (h === 'hdp' || h === 'hdp h' || h === 'hdp horas') map.hdp = colNumber;
      else if (h === 'hdf' || h === 'hdf h' || h === 'hdf horas') map.hdf = colNumber;
      else if (h === 'hedp' || h === 'hedp h' || h === 'hedp horas') map.hedp = colNumber;
      else if (h === 'hedf' || h === 'hedf h' || h === 'hedf horas') map.hedf = colNumber;
      else if (h === 'hrd' || h === 'hrd h' || h === 'hrd horas') map.hrd = colNumber;
      else if (h === 'hdce' || h === 'hdce h' || h === 'hdce horas') map.hdce = colNumber;
    });
    if (map.ug && map.inicio) {
      headerRowNumber = r;
      colMap = map;
      break;
    }
  }

  if (headerRowNumber < 0) {
    throw Object.assign(
      new Error('Cabeçalho não encontrado na planilha. Verifique se existem ao menos as colunas "UG" e "Início".'),
      { statusCode: 400 }
    );
  }

  const hasMultiHourCols = Boolean(
    colMap.hdp || colMap.hdf || colMap.hedp || colMap.hedf || colMap.hrd || colMap.hdce
  );
  const isMultiHourFormat = hasMultiHourCols && !colMap.campo;

  const clsMap = buildClassificationMap(classificacoesOns);
  const validUgSet = new Set(ugs.map((g) => String(g.ug)));
  const validClsSet = new Set(
    classificacoesOns.filter((c) => c.aplica_uhe !== false).map((c) => String(c.codigo || '').toUpperCase())
  );

  const items = [];
  const warnings = [];
  const pushItem = (item) => {
    if (items.length >= LIMITS.events) {
      throw Object.assign(new Error(`A importação aceita no máximo ${LIMITS.events} eventos.`), { statusCode: 413 });
    }
    items.push(item);
  };

  for (let r = headerRowNumber + 1; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    const ugRaw = extractCellPrimitive(readCellValue(row.getCell(colMap.ug)));
    const iniRaw = extractCellPrimitive(readCellValue(row.getCell(colMap.inicio)));
    const fimRaw = colMap.fim ? extractCellPrimitive(readCellValue(row.getCell(colMap.fim))) : iniRaw;

    // Pula linhas totalmente vazias
    if ((ugRaw === null || String(ugRaw).trim() === '') && (iniRaw === null || String(iniRaw).trim() === '')) {
      continue;
    }

    const ugText = String(ugRaw || '').trim().toUpperCase();
    let ugVal = '';
    if (/^(ALL|TODAS?|TODAS\s+UGS?)$/i.test(ugText)) {
      ugVal = 'ALL';
    } else {
      const m = ugText.match(/(\d+)/);
      if (m && (!validUgSet.size || validUgSet.has(String(Number(m[1]))))) {
        ugVal = String(Number(m[1]));
      }
    }
    if (!ugVal) {
      warnings.push(`Linha ${r}: UG "${ugRaw || ''}" não pertence à usina selecionada.`);
      continue;
    }

    const dataInicio = parseExcelDateToIso(iniRaw);
    const dataFim = parseExcelDateToIso(fimRaw || iniRaw);
    if (!dataInicio || !dataFim) {
      warnings.push(`Linha ${r}: datas inválidas (Início/Término).`);
      continue;
    }
    if (dataFim < dataInicio) {
      warnings.push(`Linha ${r}: data de término anterior ao início.`);
      continue;
    }

    const tipoRaw = colMap.tipo ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.tipo))) || '').trim().toUpperCase() : '';
    const clsRaw = colMap.classificacao ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.classificacao))) || '').trim().toUpperCase() : 'GUM';
    const classificacao = (!validClsSet.size || validClsSet.has(clsRaw)) ? (clsRaw || 'GUM') : 'GUM';
    const clsDestinoExpurgo = clsMap.get(classificacao)?.destino_expurgo || 'HRD';

    const retRaw = colMap.retorno ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.retorno))) || '').trim().toLowerCase() : '';
    const retornoDiario = retRaw.startsWith('sim') || retRaw === 's' || retRaw === '1' || retRaw === 'true' || retRaw.includes('12h');
    const descricao = colMap.descricao
      ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.descricao))) || '').trim().slice(0, 200)
      : '';

    const baseItem = {
      ug: ugVal,
      tipo_codigo: tipoRaw,
      data_inicio: dataInicio,
      data_fim: dataFim,
      classificacao,
      retorno_diario: retornoDiario,
      descricao
    };

    if (isMultiHourFormat) {
      const rawHours = {
        HDP: colMap.hdp ? parseExcelNumber(readCellValue(row.getCell(colMap.hdp))) : null,
        HDF: colMap.hdf ? parseExcelNumber(readCellValue(row.getCell(colMap.hdf))) : null,
        HEDP: colMap.hedp ? parseExcelNumber(readCellValue(row.getCell(colMap.hedp))) : null,
        HEDF: colMap.hedf ? parseExcelNumber(readCellValue(row.getCell(colMap.hedf))) : null,
        HRD: colMap.hrd ? parseExcelNumber(readCellValue(row.getCell(colMap.hrd))) : null,
        HDCE: colMap.hdce ? parseExcelNumber(readCellValue(row.getCell(colMap.hdce))) : null
      };

      const negativeCampo = CAMPOS_HORAS.find((campo) => rawHours[campo] !== null && rawHours[campo] < 0);
      if (negativeCampo) {
        warnings.push(`Linha ${r}: horas em ${negativeCampo} não podem ser negativas.`);
        continue;
      }

      const positiveImpacts = PARAMETROS_ONS.filter((c) => rawHours[c] !== null && rawHours[c] > 0);
      const positiveExpurgos = CAMPOS_EXPURGO.filter((c) => rawHours[c] !== null && rawHours[c] > 0);
      const zeroImpacts = PARAMETROS_ONS.filter((c) => rawHours[c] === 0);
      const zeroExpurgos = CAMPOS_EXPURGO.filter((c) => rawHours[c] === 0);

      if (positiveImpacts.length > 0) {
        const primaryExp = positiveExpurgos[0] || null;
        const primaryImpact = positiveImpacts.includes('HDP') ? 'HDP' : positiveImpacts[0];

        for (const campo of positiveImpacts) {
          if (primaryExp && campo === primaryImpact) {
            const expHoras = roundHours(rawHours[primaryExp]);
            const brutoHoras = roundHours(rawHours[campo] + expHoras);
            pushItem({
              ...baseItem,
              campo_impacto: campo,
              horas_brutas: String(brutoHoras),
              expurgo_horas: expHoras,
              destino_expurgo: primaryExp
            });
          } else {
            pushItem({
              ...baseItem,
              campo_impacto: campo,
              horas_brutas: String(roundHours(rawHours[campo])),
              expurgo_horas: 0,
              destino_expurgo: clsDestinoExpurgo
            });
          }
        }

        for (const extraExp of positiveExpurgos.slice(1)) {
          const expHoras = roundHours(rawHours[extraExp]);
          pushItem({
            ...baseItem,
            campo_impacto: 'HDP',
            horas_brutas: String(expHoras),
            expurgo_horas: expHoras,
            destino_expurgo: extraExp
          });
        }
      } else if (positiveExpurgos.length > 0) {
        const campoFallback = PARAMETROS_ONS.includes(tipoRaw) ? tipoRaw : 'HDP';
        for (const dest of positiveExpurgos) {
          const expHoras = roundHours(rawHours[dest]);
          pushItem({
            ...baseItem,
            campo_impacto: campoFallback,
            horas_brutas: String(expHoras),
            expurgo_horas: expHoras,
            destino_expurgo: dest
          });
        }
      } else if (zeroImpacts.length === 1) {
        pushItem({
          ...baseItem,
          campo_impacto: zeroImpacts[0],
          horas_brutas: '0',
          expurgo_horas: 0,
          destino_expurgo: clsDestinoExpurgo
        });
      } else if (zeroImpacts.length > 1) {
        const campoZero = PARAMETROS_ONS.includes(tipoRaw) ? tipoRaw : 'HDP';
        pushItem({
          ...baseItem,
          campo_impacto: campoZero,
          horas_brutas: '0',
          expurgo_horas: 0,
          destino_expurgo: clsDestinoExpurgo
        });
      } else if (zeroExpurgos.length > 0) {
        pushItem({
          ...baseItem,
          campo_impacto: 'HDP',
          horas_brutas: '0',
          expurgo_horas: 0,
          destino_expurgo: zeroExpurgos[0]
        });
      } else {
        // Todas as colunas de hora em branco: duração automática pelo período.
        const campoAuto = PARAMETROS_ONS.includes(tipoRaw) ? tipoRaw : 'HDP';
        pushItem({
          ...baseItem,
          campo_impacto: campoAuto,
          horas_brutas: '',
          expurgo_horas: 0,
          destino_expurgo: clsDestinoExpurgo
        });
      }
      continue;
    }

    // Formato legado (Parâmetro ONS + Bruto + Expurgo)
    const campoRaw = colMap.campo
      ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.campo))) || '').trim().toUpperCase()
      : '';
    const destinoRaw = colMap.destino
      ? String(extractCellPrimitive(readCellValue(row.getCell(colMap.destino))) || '').trim().toUpperCase()
      : '';
    let campoImpacto = 'HDP';
    if (PARAMETROS_ONS.includes(campoRaw)) {
      campoImpacto = campoRaw;
    } else if (PARAMETROS_ONS.includes(destinoRaw)) {
      campoImpacto = destinoRaw;
    }

    const brutoNum = colMap.bruto ? parseExcelNumber(readCellValue(row.getCell(colMap.bruto))) : null;
    if (brutoNum !== null && brutoNum < 0) {
      warnings.push(`Linha ${r}: horas brutas não podem ser negativas.`);
      continue;
    }
    // Somente células sem valor usam a duração automática; zero é explícito.
    const horasBrutas = brutoNum === null ? '' : String(brutoNum);

    const expurgoNum = colMap.expurgo ? parseExcelNumber(readCellValue(row.getCell(colMap.expurgo))) : 0;
    const expurgoHoras = expurgoNum !== null && expurgoNum >= 0 ? expurgoNum : 0;
    const destinoExpurgo = CAMPOS_EXPURGO.includes(destinoRaw) ? destinoRaw : clsDestinoExpurgo;

    pushItem({
      ...baseItem,
      campo_impacto: campoImpacto,
      horas_brutas: horasBrutas,
      expurgo_horas: expurgoHoras,
      destino_expurgo: destinoExpurgo
    });
  }

  return { items, warnings, totalRead: items.length };
}

async function buildFidCalendarWorkbook({ rows }) {
  if (!Array.isArray(rows) || rows.length > LIMITS.events) {
    throw Object.assign(new Error(`A exportação aceita até ${LIMITS.events} realocações.`), { statusCode: 400 });
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Realocações', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [
    { header: 'UG', width: 18 }, { header: 'Tipo', width: 15 }, { header: 'Horas (HDP)', width: 16 },
    { header: 'Mês original', width: 18 }, { header: 'Mês otimizado', width: 18 },
    { header: 'Deslocamento (meses)', width: 24 }, { header: 'Motivo principal', width: 55 }
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = 'A1:G1';
  sheet.getColumn(3).numFmt = '#,##0.00';
  sheet.getColumn(4).numFmt = 'mmm/yyyy';
  sheet.getColumn(5).numFmt = 'mmm/yyyy';
  for (const row of rows) {
    const original = parseIsoToUtcDate(`${row?.originalMonth}-01`);
    const optimized = parseIsoToUtcDate(`${row?.optimizedMonth}-01`);
    if (!original || !optimized || !Number.isFinite(row.hours) || row.hours < 0 || !Number.isInteger(row.delta)) {
      throw Object.assign(new Error('A tabela contém uma realocação inválida.'), { statusCode: 400 });
    }
    sheet.addRow([String(row.ug ?? '').slice(0, 40), String(row.tipo ?? '').slice(0, 40),
      row.hours, original, optimized, row.delta, String(row.reason ?? '').slice(0, 200)]);
  }
  return workbook.xlsx.writeBuffer();
}

module.exports = {
  buildFidEventsWorkbookBuffer: options => withWorkbookSlot(() => buildWorkbook(options)),
  buildFidProjectionWorkbookBuffer: options => withWorkbookSlot(() => buildProjectionWorkbook(options)),
  buildFidCalendarWorkbookBuffer: options => withWorkbookSlot(() => buildFidCalendarWorkbook(options)),
  parseFidEventsWorkbookBuffer: (buffer, options) => withWorkbookSlot(() => parseWorkbook(buffer, options))
};
