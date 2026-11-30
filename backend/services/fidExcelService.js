/**
 * Serviço de exportação e importação Excel (.xlsx) para a Tabela de Manutenções
 * Previstas do Simulador FID, seguindo o modelo visual de Catalogo_MPP2_Ilha_Solteira.xlsx
 * com seletores (Data Validation) nas colunas categóricas.
 */

const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { LIMITS, validateWorkbookArchive, withWorkbookSlot } = require('./workbookSafety');

const PARAMETROS_ONS = ['HDP', 'HDF', 'HEDP', 'HEDF'];
const OPCOES_RETORNO = ['Não (24h)', 'Sim (12h)'];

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

/**
 * Gera um buffer .xlsx no modelo de Catalogo_MPP2_Ilha_Solteira.xlsx
 * com aba oculta "Listas" alimentando os seletores (Data Validation) da planilha.
 */
async function buildWorkbook({
  usina,
  ugs = [],
  tiposManutencao = [],
  classificacoesOns = [],
  tipoFiltro = '',
  events = [],
  includeOrigin = false,
  subtitle = ''
} = {}) {
  if (!Array.isArray(events) || events.length > LIMITS.events) {
    throw Object.assign(new Error('A exportação aceita no máximo 5000 eventos.'), { statusCode: 413 });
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
  if (!clsOptions.length) clsOptions.push('GUM', 'GIS', 'GIM', 'GMT', 'GIC');

  wsLists.getRow(1).values = ['UG', 'Tipo', 'Classif_ONS', 'Parametro_ONS', 'Retorno_Diario', 'Usina'];
  const maxListLen = Math.max(ugOptions.length, tipoOptions.length, clsOptions.length, PARAMETROS_ONS.length, OPCOES_RETORNO.length, 1);
  for (let i = 0; i < maxListLen; i += 1) {
    wsLists.getRow(i + 2).values = [
      ugOptions[i] ?? null,
      tipoOptions[i] ?? null,
      clsOptions[i] ?? null,
      PARAMETROS_ONS[i] ?? null,
      OPCOES_RETORNO[i] ?? null,
      i === 0 ? plantName : null
    ];
  }

  const dataStartRow = 9;
  const templateExtraRows = includeOrigin ? 0 : 40;
  const totalDataRows = Math.max(events.length, 1) + templateExtraRows;
  const dataEndRow = dataStartRow + totalDataRows - 1;

  // Cabeçalho executivo (linhas 2-7, idêntico ao modelo Catalogo_MPP2_Ilha_Solteira.xlsx)
  ws.getCell('A2').value = includeOrigin
    ? 'Tabela Completa de Manutenções (Plano Oficial + Cenário Simulado)'
    : 'Catálogo de Intervenções Programadas';
  ws.getCell('A2').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FF123A5A' } };

  const filtroLabel = tipoFiltro ? `Tipo: ${tipoFiltro}` : 'Todos os tipos';
  ws.getCell('A3').value = subtitle
    || `UHE ${plantName}${plantSigla ? ` (${plantSigla})` : ''} · ${filtroLabel} · Simulador FID (intervenções e expurgos ONS)`;
  ws.getCell('A3').font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };

  const kpiLabels = [
    ['A5', 'Intervenções'],
    ['E5', 'Horas brutas (h)'],
    ['I5', 'Expurgo ONS (h)'],
    ['L5', 'Indisp. líquida (h)']
  ];
  kpiLabels.forEach(([addr, text]) => {
    const cell = ws.getCell(addr);
    cell.value = text;
    cell.font = { name: 'Arial', size: 10, color: { argb: 'FF475B70' } };
  });

  const kpiFormulas = [
    ['A6', `SUBTOTAL(103,B${dataStartRow}:B${dataEndRow})`, '0'],
    ['E6', `SUBTOTAL(109,J${dataStartRow}:J${dataEndRow})`, '#,##0.00'],
    ['I6', `SUBTOTAL(109,K${dataStartRow}:K${dataEndRow})`, '#,##0.00'],
    ['L6', `SUBTOTAL(109,L${dataStartRow}:L${dataEndRow})`, '#,##0.00']
  ];
  kpiFormulas.forEach(([addr, formula, numFmt]) => {
    const cell = ws.getCell(addr);
    cell.value = { formula };
    cell.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF123A5A' } };
    cell.numFmt = numFmt;
  });

  ws.getCell('A7').value = 'Fonte · Simulador FID / Base ONS RO-AO.BR.04 · Use os seletores nas colunas UG, Tipo, Classif., Parâmetro ONS e Ret. diário.';
  ws.getCell('A7').font = { name: 'Arial', size: 9.5, italic: true, color: { argb: 'FF475B70' } };

  // Cabeçalho da tabela (linha 8)
  const headers = [
    'Usina',
    'UG',
    'Tipo',
    'Classif.',
    'Parâmetro ONS',
    'Início',
    'Término',
    'Dias',
    'Ret. diário',
    'Bruto (h)',
    'Expurgo (h)',
    'HDP Líq. (h)',
    'Destino ONS',
    'Descrição',
    ...(includeOrigin ? ['Origem'] : [])
  ];
  const lastColIndex = headers.length;
  const lastColLetter = includeOrigin ? 'O' : 'N';
  const headerRow = ws.getRow(8);
  headerRow.height = 24;
  headers.forEach((title, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = title;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF123A5A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0F6' } };
    cell.alignment = { vertical: 'middle', horizontal: idx >= 7 && idx <= 11 ? 'right' : 'left' };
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

  for (let i = 0; i < totalDataRows; i += 1) {
    const rowNum = dataStartRow + i;
    const ev = events[i] || null;
    const row = ws.getRow(rowNum);
    row.height = 20;

    if (ev) {
      const dIni = parseIsoToUtcDate(ev.data_inicio);
      const dFim = parseIsoToUtcDate(ev.data_fim);
      const retornoLabel = ev.retorno_diario ? 'Sim (12h)' : 'Não (24h)';
      const campo = PARAMETROS_ONS.includes(String(ev.campo_impacto || '').toUpperCase())
        ? String(ev.campo_impacto).toUpperCase()
        : 'HDP';
      const expurgo = Math.max(0, Number(ev.expurgo_horas) || 0);
      const hasCustomBruto = ev.horas_brutas !== '' && ev.horas_brutas !== null && ev.horas_brutas !== undefined && Number.isFinite(Number(ev.horas_brutas));

      row.getCell(1).value = plantName;
      row.getCell(2).value = formatUgLabel(ev.ug);
      row.getCell(3).value = String(ev.tipo_codigo || ev.tipo_manut || tipoFiltro || '').trim().toUpperCase() || null;
      row.getCell(4).value = String(ev.classificacao || 'GUM').trim().toUpperCase();
      row.getCell(5).value = campo;
      row.getCell(6).value = dIni;
      row.getCell(7).value = dFim;
      row.getCell(8).value = { formula: `IF(AND(F${rowNum}<>"",G${rowNum}<>""),G${rowNum}-F${rowNum}+1,"")` };
      row.getCell(9).value = retornoLabel;
      row.getCell(10).value = hasCustomBruto
        ? Number(ev.horas_brutas)
        : { formula: `IF(H${rowNum}="","",H${rowNum}*IF(LEFT(I${rowNum},3)="Sim",12,24))` };
      row.getCell(11).value = expurgo;
      row.getCell(12).value = { formula: `IF(J${rowNum}="","",MAX(0,J${rowNum}-K${rowNum}))` };
      row.getCell(13).value = { formula: `IF(B${rowNum}="","",IF(K${rowNum}>0,"HRD",E${rowNum}))` };
      row.getCell(14).value = String(ev.descricao || '').trim() || null;
      if (includeOrigin) {
        row.getCell(15).value = String(ev.origem || 'Plano Oficial').trim();
      }
    } else {
      // Linha em branco pronta com fórmulas automáticas (referencia célula segura em Listas)
      row.getCell(1).value = { formula: `IF(B${rowNum}="","",'Listas'!$F$2)` };
      row.getCell(8).value = { formula: `IF(AND(F${rowNum}<>"",G${rowNum}<>""),G${rowNum}-F${rowNum}+1,"")` };
      row.getCell(10).value = { formula: `IF(H${rowNum}="","",H${rowNum}*IF(LEFT(I${rowNum},3)="Sim",12,24))` };
      row.getCell(12).value = { formula: `IF(J${rowNum}="","",MAX(0,J${rowNum}-K${rowNum}))` };
      row.getCell(13).value = { formula: `IF(B${rowNum}="","",IF(K${rowNum}>0,"HRD",IF(E${rowNum}="","HDP",E${rowNum})))` };
    }

    const isSimulatedRow = includeOrigin && ev && String(ev.origem || '').toLowerCase().startsWith('simulado');
    for (let c = 1; c <= lastColIndex; c += 1) {
      const cell = row.getCell(c);
      cell.font = { name: 'Arial', size: 10, color: { argb: isSimulatedRow ? 'FF0B4F6C' : 'FF152D42' } };
      cell.border = thinBorder;
      if (isSimulatedRow) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEBF6FC' } };
      } else if (i % 2 === 1 && ev) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7FAFC' } };
      }
      if (c === 6 || c === 7) cell.numFmt = 'dd/mm/yyyy';
      if (c === 8) cell.numFmt = '0';
      if (c === 10 || c === 11 || c === 12) cell.numFmt = '#,##0.00';
    }

    // Seletores (Data Validation) nas colunas categóricas
    row.getCell(2).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Listas'!$A$2:$A$${ugOptions.length + 1}`],
      showErrorMessage: true,
      errorTitle: 'UG inválida',
      error: 'Selecione uma UG válida da lista desta usina.'
    };
    row.getCell(3).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Listas'!$B$2:$B$${tipoOptions.length + 1}`]
    };
    row.getCell(4).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Listas'!$C$2:$C$${clsOptions.length + 1}`],
      showErrorMessage: true,
      errorTitle: 'Classificador ONS inválido',
      error: 'Selecione um classificador ONS da lista (ex.: GUM, GIS, GIM, GMT, GIC).'
    };
    row.getCell(5).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Listas'!$D$2:$D$${PARAMETROS_ONS.length + 1}`],
      showErrorMessage: true,
      errorTitle: 'Parâmetro ONS inválido',
      error: 'Selecione HDP, HDF, HEDP ou HEDF.'
    };
    row.getCell(9).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`'Listas'!$E$2:$E$${OPCOES_RETORNO.length + 1}`]
    };
  }

  // Larguras das colunas (baseadas no modelo Catalogo_MPP2_Ilha_Solteira.xlsx com folga p/ edição)
  const widths = [16, 12, 11, 11, 15, 13, 13, 8, 13, 13, 13, 14, 13, 28, ...(includeOrigin ? [22] : [])];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

async function normalizePrefixedXlsxBuffer(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !name.endsWith('.xml') || !name.startsWith('xl/')) continue;
    let xml = await entry.async('string');
    const orig = xml;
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
 * Lê um arquivo .xlsx enviado pelo usuário (seja o exportado pelo Simulador FID
 * ou o modelo Catalogo_MPP2_Ilha_Solteira.xlsx) e converte para linhas da tabela.
 */
async function parseWorkbook(buffer, {
  ugs = [],
  classificacoesOns = []
} = {}) {
  await validateWorkbookArchive(buffer);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer, { ignoreNodes: ['dataValidations', 'mergeCells'] });
  } catch {
    const normalizedBuf = await normalizePrefixedXlsxBuffer(buffer);
    try { await wb.xlsx.load(normalizedBuf, { ignoreNodes: ['dataValidations', 'mergeCells'] }); }
    catch { throw Object.assign(new Error('Não foi possível ler a planilha XLSX.'), { statusCode: 400 }); }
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
      const h = normalizeHeader(extractCellPrimitive(cell.value));
      if (!h) return;
      if (h === 'ug' || h === 'unidade' || h === 'unidade geradora') map.ug = colNumber;
      else if (h === 'tipo' || h === 'tipo manut' || h === 'tipo de manutencao' || h === 'tipo manutencao') map.tipo = colNumber;
      else if (h.startsWith('classif')) map.classificacao = colNumber;
      else if (h.startsWith('parametro') || h === 'campo' || h === 'campo impacto') map.campo = colNumber;
      else if (h === 'estagio') map.estagio = colNumber;
      else if (h === 'inicio' || h === 'data inicial' || h === 'data inicio') map.inicio = colNumber;
      else if (h === 'termino' || h === 'fim' || h === 'data final' || h === 'data fim') map.fim = colNumber;
      else if (h.startsWith('ret') || h.includes('retorno')) map.retorno = colNumber;
      else if (h.startsWith('bruto') || h.includes('horas brutas')) map.bruto = colNumber;
      else if (h.startsWith('expurgo')) map.expurgo = colNumber;
      else if (h.startsWith('destino')) map.destino = colNumber;
      else if (h.startsWith('desc')) map.descricao = colNumber;
      else if (h === 'usina' || h === 'uhe') map.usina = colNumber;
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

  const validUgSet = new Set(ugs.map((g) => String(g.ug)));
  const validClsSet = new Set(
    classificacoesOns.filter((c) => c.aplica_uhe !== false).map((c) => String(c.codigo || '').toUpperCase())
  );

  const items = [];
  const warnings = [];

  for (let r = headerRowNumber + 1; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    const ugRaw = extractCellPrimitive(row.getCell(colMap.ug).value);
    const iniRaw = extractCellPrimitive(row.getCell(colMap.inicio).value);
    const fimRaw = colMap.fim ? extractCellPrimitive(row.getCell(colMap.fim).value) : iniRaw;

    // Pula linhas totalmente vazias
    if ((ugRaw === null || String(ugRaw).trim() === '') && (iniRaw === null || String(iniRaw).trim() === '')) {
      continue;
    }
    if (items.length >= LIMITS.events) {
      throw Object.assign(new Error(`A importação aceita no máximo ${LIMITS.events} eventos.`), { statusCode: 413 });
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

    const tipoRaw = colMap.tipo ? String(extractCellPrimitive(row.getCell(colMap.tipo).value) || '').trim().toUpperCase() : '';
    const clsRaw = colMap.classificacao ? String(extractCellPrimitive(row.getCell(colMap.classificacao).value) || '').trim().toUpperCase() : 'GUM';
    const classificacao = (!validClsSet.size || validClsSet.has(clsRaw)) ? (clsRaw || 'GUM') : 'GUM';

    const campoRaw = colMap.campo
      ? String(extractCellPrimitive(row.getCell(colMap.campo).value) || '').trim().toUpperCase()
      : '';
    const destinoRaw = colMap.destino
      ? String(extractCellPrimitive(row.getCell(colMap.destino).value) || '').trim().toUpperCase()
      : '';
    let campoImpacto = 'HDP';
    if (PARAMETROS_ONS.includes(campoRaw)) {
      campoImpacto = campoRaw;
    } else if (PARAMETROS_ONS.includes(destinoRaw)) {
      campoImpacto = destinoRaw;
    }

    const retRaw = colMap.retorno ? String(extractCellPrimitive(row.getCell(colMap.retorno).value) || '').trim().toLowerCase() : '';
    const retornoDiario = retRaw.startsWith('sim') || retRaw === 's' || retRaw === '1' || retRaw === 'true' || retRaw.includes('12h');

    const d1 = parseIsoToUtcDate(dataInicio);
    const d2 = parseIsoToUtcDate(dataFim);
    const dias = Math.round((d2.getTime() - d1.getTime()) / 86400000) + 1;
    const defaultBruto = dias * (retornoDiario ? 12 : 24);
    const brutoCellVal = colMap.bruto ? row.getCell(colMap.bruto).value : null;
    const isFormulaBruto = Boolean(brutoCellVal && typeof brutoCellVal === 'object' && 'formula' in brutoCellVal);
    const brutoNum = colMap.bruto ? parseExcelNumber(brutoCellVal) : null;
    const horasBrutas = (!isFormulaBruto && brutoNum !== null && brutoNum > 0 && Math.abs(brutoNum - defaultBruto) > 0.01)
      ? String(brutoNum)
      : '';

    const expurgoNum = colMap.expurgo ? parseExcelNumber(row.getCell(colMap.expurgo).value) : 0;
    const expurgoHoras = expurgoNum !== null && expurgoNum >= 0 ? expurgoNum : 0;
    const descricao = colMap.descricao
      ? String(extractCellPrimitive(row.getCell(colMap.descricao).value) || '').trim().slice(0, 200)
      : '';

    items.push({
      ug: ugVal,
      tipo_codigo: tipoRaw,
      campo_impacto: campoImpacto,
      data_inicio: dataInicio,
      data_fim: dataFim,
      classificacao,
      horas_brutas: horasBrutas,
      expurgo_horas: expurgoHoras,
      retorno_diario: retornoDiario,
      descricao
    });
  }

  return { items, warnings, totalRead: items.length };
}

module.exports = {
  buildFidEventsWorkbookBuffer: options => withWorkbookSlot(() => buildWorkbook(options)),
  parseFidEventsWorkbookBuffer: (buffer, options) => withWorkbookSlot(() => parseWorkbook(buffer, options))
};
