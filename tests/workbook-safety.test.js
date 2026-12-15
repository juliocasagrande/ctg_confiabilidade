const { test } = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { LIMITS, validateWorkbookArchive, withWorkbookSlot } = require('../backend/services/workbookSafety');
const { buildFidEventsWorkbookBuffer, parseFidEventsWorkbookBuffer } = require('../backend/services/fidExcelService');
async function zipWith(xml) { const zip = new JSZip(); zip.file('xl/worksheets/sheet1.xml', xml); return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }); }
test('planilha exportada continua importável com UG e datas preservadas', async () => {
  const buffer = await buildFidEventsWorkbookBuffer({ usina: { usina: 'Teste' }, ugs: [{ ug: 1 }], events: [
    { ug: '1', data_inicio: '2026-01-01', data_fim: '2026-01-02', tipo_codigo: 'MPP1', classificacao: 'GUM' }
  ] });
  const result = await parseFidEventsWorkbookBuffer(buffer, { ugs: [{ ug: 1 }] });
  assert.equal(result.items.length, 1); assert.equal(result.items[0].ug, '1'); assert.equal(result.items[0].data_inicio, '2026-01-01');
});
test('ZIP com expansão acima do limite é rejeitado mesmo com tamanho declarado falso', async () => {
  const zip = new JSZip(); zip.file('oversized.bin', Buffer.alloc(LIMITS.expanded + 1, 65));
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  assert.ok(buffer.length < LIMITS.compressed);
  const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  buffer.writeUInt32LE(1, central + 24);
  await assert.rejects(validateWorkbookArchive(buffer), error => error.statusCode === 413);
});
test('índices esparsos, entidades XML e faixas gigantes são recusados antes do ExcelJS', async () => {
  for (const xml of ['<worksheet><row r="1048576"/></worksheet>',
    '<worksheet><row r="&#49;048576"/></worksheet>', '<worksheet><c r="XFD1"/></worksheet>',
    '<worksheet><mergeCell ref="A1:BL10000"/></worksheet>', '<worksheet><col min="1" max="16384"/></worksheet>',
    '<!DOCTYPE worksheet [<!ENTITY a "x">]><worksheet/>']) {
    await assert.rejects(validateWorkbookArchive(await zipWith(xml)), e => [400, 413].includes(e.statusCode));
  }
});
test('ZIP truncado e excesso de entradas são recusados', async () => {
  await assert.rejects(validateWorkbookArchive(Buffer.from('not a workbook')), e => e.statusCode === 400);
  const zip = new JSZip(); for (let i = 0; i <= LIMITS.entries; i++) zip.file('file' + i, '');
  await assert.rejects(validateWorkbookArchive(await zip.generateAsync({ type: 'nodebuffer' })), e => e.statusCode === 413);
});
test('operações Excel concorrentes são recusadas e a vaga é liberada após falha', async () => {
  let release; const first = withWorkbookSlot(() => new Promise(resolve => { release = resolve; }));
  await assert.rejects(withWorkbookSlot(() => 'second'), e => e.statusCode === 429); release(); await first;
  await assert.rejects(withWorkbookSlot(() => { throw Error('parse failed'); }));
  assert.equal(await withWorkbookSlot(() => 'recovered'), 'recovered');
  await assert.rejects(buildFidEventsWorkbookBuffer({ events: Array(LIMITS.events + 1).fill({}) }), e => e.statusCode === 413);
});

test('nomes ZIP que o JSZip normalizaria não contornam a validação dos índices', async () => {
  for (const name of ['./xl/worksheets/sheet1.xml', 'xl/worksheets/./sheet1.xml', 'xl//worksheets/sheet1.xml']) {
    const zip = new JSZip(); zip.file(name, '<worksheet><row r="1048576"/></worksheet>');
    await assert.rejects(validateWorkbookArchive(await zip.generateAsync({ type: 'nodebuffer' })), e => [400, 413].includes(e.statusCode));
  }
});

test('metadados não podem ampliar intervalos em milhões de objetos', async () => {
  for (const xml of ['<worksheet><mergeCell ref="A10000:BL1"/></worksheet>',
    '<worksheet><dataValidation sqref="A1:BL10000"/></worksheet>']) {
    await assert.rejects(validateWorkbookArchive(await zipWith(xml)), e => [400, 413].includes(e.statusCode));
  }
});

test('importação descarta nomes definidos do workbook e preserva os eventos', async () => {
  const ugs = [{ ug: 1 }];
  const buffer = await buildFidEventsWorkbookBuffer({
    usina: { usina: 'Teste' },
    ugs,
    events: [{ ug: '1', data_inicio: '2026-01-01', data_fim: '2026-01-02', tipo_codigo: 'MPP1', classificacao: 'GUM' }]
  });
  const zip = await JSZip.loadAsync(buffer);
  const workbookPath = 'xl/workbook.xml';
  const workbookXml = await zip.file(workbookPath).async('string');
  const definedNames = '<definedNames><definedName name="x">Teste!$A$1:$XFD$1048576</definedName></definedNames>';
  zip.file(workbookPath, workbookXml.replace(/<\/workbook>/, `${definedNames}</workbook>`));

  const imported = await parseFidEventsWorkbookBuffer(await zip.generateAsync({ type: 'nodebuffer' }), { ugs });
  assert.equal(imported.items.length, 1);
  assert.equal(imported.items[0].ug, '1');
  assert.equal(imported.items[0].data_inicio, '2026-01-01');
});

test('referências malformadas não são interpretadas permissivamente pelo consumidor', async () => {
  for (const ref of ['X~FD1', 'X FD1', 'BL0', 'A1:XFD1']) {
    await assert.rejects(validateWorkbookArchive(await zipWith('<worksheet><c r="' + ref + '"/></worksheet>')), e => [400, 413].includes(e.statusCode));
  }
});

test('metadados customXml do SharePoint/Office e seleção de coluna inteira não bloqueiam a importação', async () => {
  const ugs = [{ ug: 1 }];
  const buffer = await buildFidEventsWorkbookBuffer({
    usina: { usina: 'Teste' },
    ugs,
    events: [{ ug: '1', data_inicio: '2026-01-01', data_fim: '2026-01-02', tipo_codigo: 'MPP1', classificacao: 'GUM' }]
  });
  const zip = await JSZip.loadAsync(buffer);
  zip.file(
    'customXml/item2.xml',
    '<ct:contentTypeSchema xmlns:ct="http://schemas.microsoft.com/office/2006/metadata/contentType" xmlns:xsd="http://www.w3.org/2001/XMLSchema">'
    + '<xsd:schema><xsd:element ref="ns2:Data_x0020_de_x0020_Expiracao"/><xsd:attribute ref="pc:EntityName"/></xsd:schema>'
    + '</ct:contentTypeSchema>'
  );
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const sheetXml = await zip.file(sheetPath).async('string');
  zip.file(sheetPath, sheetXml.replace('</sheetView>', '<selection activeCell="B1" sqref="B1:B1048576"/></sheetView>'));

  const imported = await parseFidEventsWorkbookBuffer(await zip.generateAsync({ type: 'nodebuffer' }), { ugs });
  assert.equal(imported.items.length, 1);
  assert.equal(imported.items[0].ug, '1');
  assert.equal(imported.items[0].data_inicio, '2026-01-01');
});

test('customXml continua rejeitando DOCTYPE/XXE e tentativa de embutir worksheet fora de xl/', async () => {
  for (const xml of [
    '<!DOCTYPE schema [<!ENTITY a "x">]><schema/>',
    '<worksheet><row r="1048576"/></worksheet>',
    '<workbook/>'
  ]) {
    const zip = new JSZip();
    zip.file('customXml/item1.xml', xml);
    await assert.rejects(validateWorkbookArchive(await zip.generateAsync({ type: 'nodebuffer' })), e => e.statusCode === 400);
  }
});
