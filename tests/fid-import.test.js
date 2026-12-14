const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const {
  buildFidEventsWorkbookBuffer,
  buildFidProjectionWorkbookBuffer,
  parseFidEventsWorkbookBuffer
} = require('../backend/services/fidExcelService');
const { validateWorkbookArchive, LIMITS } = require('../backend/services/workbookSafety');
const { parseScenarioPayload, commitSimulatedEventsToPlanning } = require('../backend/repositories/fidSimulatorRepository');

async function workbook(hours, extended = false) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Manutencoes');
  ws.addRow(['UG', 'Início', 'Término', 'Tipo', 'Parâmetro ONS', 'Bruto (h)', 'Expurgo (h)']);
  for (const value of hours) ws.addRow(['UG-01', '2026-11-01', '2026-11-30', 'HDF', 'HDF', value, 0]);
  ws.getCell('A2').dataValidation = { type: 'list', formulae: ['"UG-01,UG-02"'] };
  const buffer = await wb.xlsx.writeBuffer();
  if (!extended) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const name = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(name).async('string');
  const ext = '<extLst><ext uri="test"><x14:dataValidations xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main" count="1"><x14:dataValidation type="list"><x14:formula1><xm:f>"UG-01,UG-02"</xm:f></x14:formula1><xm:sqref>A2:A10</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>';
  zip.file(name, xml.replace('</worksheet>', ext + '</worksheet>'));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}


async function workbookWithNames(buffer, prefixed = false) {
  const zip = await JSZip.loadAsync(buffer);
  const name = 'xl/workbook.xml';
  let xml = await zip.file(name).async('string');
  const metadata = '<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">\'Manutencoes\'!$A$8:$N$4848</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">\'Manutencoes\'!$A$1:$N$100000</definedName><definedName name="Lista&gt;Teste">\'Manutencoes\'!$A:$A</definedName><!-- literal </definedNames> within comment --></definedNames>';
  xml = xml.replace('</workbook>', metadata + '</workbook>');
  if (prefixed) {
    xml = xml.replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
      .replace(/<(\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, '<$1x:$2');
  }
  zip.file(name, xml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('Excel filter, print and named-range metadata do not block import', async () => {
  for (const prefixed of [false, true]) {
    const buffer = await workbookWithNames(await workbook([0, 12.34567], true), prefixed);
    const parsed = await parseFidEventsWorkbookBuffer(buffer);
    assert.equal(parsed.items.length, 2);
    assert.deepEqual(parsed.items.map(item => item.horas_brutas), ['0', '12.34567']);
    assert.equal(parsed.warnings.length, 0);
  }
});

async function validationArchive(reference) {
  const zip = new JSZip();
  const sqref = reference === null ? '' : '<xm:sqref>' + reference + '</xm:sqref>';
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:dataValidation>' + sqref + '</x14:dataValidation></worksheet>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('classic and extended Excel dropdowns import successfully', async () => {
  for (const extended of [false, true]) {
    const parsed = await parseFidEventsWorkbookBuffer(await workbook([12.34567], extended));
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].horas_brutas, '12.34567');
    assert.equal(parsed.warnings.length, 0);
  }
});

test('numeric and formula zero HDF rows remain zero; only empty hours are automatic', async () => {
  const parsed = await parseFidEventsWorkbookBuffer(await workbook([0, { formula: '0', result: 0 }, null, 719.99999]));
  assert.deepEqual(parsed.items.map(item => item.horas_brutas), ['0', '0', '', '719.99999']);
  assert.equal(parsed.warnings.length, 0);
  const { ratearManutencaoSimulada } = await import('../public/js/fid-engine.mjs');
  assert.deepEqual(parsed.items.map(item => ratearManutencaoSimulada(item).horas_brutas), [0, 0, 720, 719.99999]);
});

test('negative gross hours produce a warning instead of becoming automatic hours', async () => {
  const parsed = await parseFidEventsWorkbookBuffer(await workbook([-1, 0]));
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].horas_brutas, '0');
  assert.equal(parsed.warnings.length, 1);
});

test('extended dropdowns retain range size and coordinate limits', async () => {
  for (const reference of [`A${LIMITS.rows + 1}`, 'BM1', 'A1:BL10000']) {
    await assert.rejects(validateWorkbookArchive(await validationArchive(reference)), { statusCode: 413 });
  }
});

test('missing and malformed extended dropdown references remain invalid', async () => {
  for (const reference of [null, '', 'not-a-cell', 'A0']) {
    await assert.rejects(validateWorkbookArchive(await validationArchive(reference)), { statusCode: 400 });
  }
});

const event = {
  ug: 1, tipo_codigo: 'HDF', campo_impacto: 'HDF',
  data_inicio: '2026-11-01', data_fim: '2026-11-30',
  horas_brutas: 0, expurgo_horas: 0
};
const payload = {
  nome: 'Catalogo', plantId: 1, mes_base: '2026-10',
  horizonte_meses: 264, eventos: Array.from({ length: LIMITS.events }, () => ({ ...event }))
};

test('scenario accepts 10000 events including zero hours and still rejects excess events', () => {
  const parsed = parseScenarioPayload(payload);
  assert.equal(parsed.eventos.length, 10000);
  assert.equal(parsed.eventos[0].horasBrutas, 0);
  assert.throws(() => parseScenarioPayload({ ...payload, eventos: [...payload.eventos, event] }), { statusCode: 400 });
  assert.throws(() => parseScenarioPayload({ ...payload, eventos: [{ ...event, horas_brutas: -1 }] }), { statusCode: 400 });
  assert.throws(() => parseScenarioPayload({ ...payload, eventos: [{ ...event, horas_brutas: '' }] }), { statusCode: 400 });
});

test('parseScenarioPayload enforces 24h/day limit per event period while allowing long multi-month durations', () => {
  const basePayload = {
    nome: 'Validação Período',
    plantId: 1,
    mes_base: '2026-10',
    horizonte_meses: 60
  };
  assert.throws(
    () => parseScenarioPayload({
      ...basePayload,
      eventos: [{
        ug: 1,
        tipo_codigo: 'HDF',
        campo_impacto: 'HDF',
        data_inicio: '2027-07-30',
        data_fim: '2027-07-30',
        horas_brutas: 48,
        expurgo_horas: 0
      }]
    }),
    (err) => err.statusCode === 400 && /excedem o limite de 24 h\/dia/i.test(err.message)
  );

  const ok120 = parseScenarioPayload({
    ...basePayload,
    eventos: [{
      ug: 8,
      tipo_codigo: 'HDF',
      campo_impacto: 'HDP',
      data_inicio: '2027-07-30',
      data_fim: '2027-11-26',
      horas_brutas: 2880,
      expurgo_horas: 0
    }]
  });
  assert.equal(ok120.eventos[0].horasBrutas, 2880);

  const ok366 = parseScenarioPayload({
    ...basePayload,
    eventos: [{
      ug: 1,
      tipo_codigo: 'MOD',
      campo_impacto: 'HDP',
      data_inicio: '2028-01-01',
      data_fim: '2028-12-31',
      horas_brutas: 8784,
      expurgo_horas: 0
    }]
  });
  assert.equal(ok366.eventos[0].horasBrutas, 8784);
});

// Exercise the HTTP handler and controller while replacing authentication and
// database writes, so no server is started and no real scenario is saved.
function testHandler() {
  const root = path.resolve(__dirname, '..');
  const controllerModule = { exports: {} };
  let saves = 0;
  const repository = {
    async getFidSimulatorData() {
      return { usinas: [{ cod_ceg: 'TEST', usina: 'Ilha Solteira' }],
        ugs: Array.from({ length: 20 }, (_, i) => ({ ug: i + 1, cod_ceg: 'TEST' })),
        classificacoes_ons: [{ codigo: 'GUM' }] };
    },
    async createScenario(body) { saves++; return { id: 1, total: parseScenarioPayload(body).eventos.length }; },
    async updateScenario(id, body) { saves++; return { id: Number(id), total: parseScenarioPayload(body).eventos.length }; },
    async commitSimulatedEventsToPlanning(body) {
      saves++;
      const list = Array.isArray(body.events) ? body.events : [];
      return { createdIds: list.map((_, i) => i + 1), total: list.length };
    }
  };
  const authorization = {
    async loadAuthorization() { return {}; }, assertPermission() {}, allowedPlants() { return null; }
  };
  loadLocalModule(path.join(root, 'backend/controllers/dashboardController.js'), {
    module: controllerModule, exports: controllerModule.exports, Buffer, console,
    require(name) {
      if (name === '../repositories/fidSimulatorRepository') return repository;
      if (name === '../services/fidExcelService') return { buildFidProjectionWorkbookBuffer, parseFidEventsWorkbookBuffer };
      if (name === '../services/authorizationService') return authorization;
      if (name === '../services/fidCollabService') return require('../backend/services/fidCollabService');
      return {};
    }
  });
  const nativeRequire = createRequire(path.join(root, 'server.js'));
  const serverModule = { exports: {} };
  const sandbox = {
    module: serverModule, exports: serverModule.exports, __dirname: root, Buffer, URL, process,
    console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer() { return { listen() {} }; } };
      if (name === 'dotenv') return { config() {} };
      if (name === './backend/controllers/dashboardController') return controllerModule.exports;
      if (name === './backend/controllers/authController') return { async authenticateRequest() { return { id: 1, admin: true }; }, assertSameOrigin() {} };
      if (name === './backend/config/auth') return { getAuthConfig() { return { secureCookie: false }; } };
      if (name === './backend/services/authorizationService') return authorization;
      if (name === './backend/services/readCache') return { executiveCache: { clear() {} } };
      return nativeRequire(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'server.js'), 'utf8') + '\nmodule.exports = { handleRequest };', sandbox);
  return { handle: serverModule.exports.handleRequest, saves: () => saves };
}

function request(method, url, buffer, includeLength = true) {
  const req = Readable.from([buffer]);
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = { host: 'localhost', 'content-type': 'application/json' };
  if (includeLength) req.headers['content-length'] = String(buffer.length);
  return req;
}

function response() {
  return {
    headersSent: false, setHeader() {}, once() {},
    writeHead(code) { this.statusCode = code; this.headersSent = true; },
    end(body) { this.body = JSON.parse(String(body)); }
  };
}


test('HTTP import reads a workbook saved with Excel filter and dropdown metadata', async () => {
  const app = testHandler();
  const file = await workbookWithNames(await workbook([0, 12.34567], true));
  const buffer = Buffer.from(JSON.stringify({ cod_ceg: 'TEST', fileBase64: file.toString('base64') }));
  const res = response();
  await app.handle(request('POST', '/api/fid-simulator/import-excel', buffer), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.items.length, 2);
  assert.deepEqual(res.body.items.map(item => item.horas_brutas), ['0', '12.34567']);
  assert.equal(res.body.warnings.length, 0);
});

test('scenario create and update accept catalogs larger than 512 KB through HTTP', async () => {
  const app = testHandler();
  const buffer = Buffer.from(JSON.stringify(payload));
  assert.ok(buffer.length > 512 * 1024);
  for (const [method, url] of [['POST', '/api/fid-simulator/scenarios'], ['PUT', '/api/fid-simulator/scenarios/1']]) {
    const res = response();
    await app.handle(request(method, url, buffer), res);
    assert.ok([200, 201].includes(res.statusCode), JSON.stringify(res.body));
    assert.equal(res.body.item.total, 10000);
  }
  assert.equal(app.saves(), 2);
});

test('commit-planning accepts catalogs larger than 512 KB through HTTP and still enforces 14 MB and event limits', async () => {
  const app = testHandler();
  const commitEvents = Array.from({ length: 5000 }, (_, i) => ({
    unitId: (i % 20) + 1,
    typeId: 1,
    start: '2046-12-01',
    end: '2046-12-31',
    classification: 'GUM',
    expurgoHoras: 0,
    retornoDiario: false,
    description: 'Manutenção simulada',
    legend: 'SIM-FID'
  }));
  const buffer = Buffer.from(JSON.stringify({ events: commitEvents }));
  assert.ok(buffer.length > 512 * 1024);
  const res = response();
  await app.handle(request('POST', '/api/fid-simulator/commit-planning', buffer), res);
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.equal(res.body.total, 5000);

  const tooBig = Buffer.alloc(14 * 1024 * 1024 + 1, 32);
  for (const includeLength of [true, false]) {
    const resBig = response();
    await app.handle(request('POST', '/api/fid-simulator/commit-planning', tooBig, includeLength), resBig);
    assert.equal(resBig.statusCode, 413);
  }

  const tooMany = Array.from({ length: LIMITS.events + 1 }, () => commitEvents[0]);
  await assert.rejects(
    commitSimulatedEventsToPlanning({ events: tooMany }, { id: 1 }),
    { statusCode: 400 }
  );
});

test('HTTP limits still reject oversized scenarios and large unrelated requests', async () => {
  const app = testHandler();
  const tooBig = Buffer.alloc(14 * 1024 * 1024 + 1, 32);
  for (const includeLength of [true, false]) {
    const res = response();
    await app.handle(request('POST', '/api/fid-simulator/scenarios', tooBig, includeLength), res);
    assert.equal(res.statusCode, 413);
  }
  const res = response();
  await app.handle(request('POST', '/api/planning', Buffer.alloc(512 * 1024 + 1)), res);
  assert.equal(res.statusCode, 413);
  assert.equal(app.saves(), 0);
});

test('Excel export separates hour types into distinct columns grouped by Usina, UG and dates, and re-imports faithfully', async () => {
  const ugs = [{ ug: 1 }, { ug: 2 }, { ug: 3 }];
  const classificacoesOns = [
    { codigo: 'GUM', aplica_uhe: true, expurgo_integral: false, destino_expurgo: '' },
    { codigo: 'GIM', aplica_uhe: true, expurgo_integral: false, destino_expurgo: 'HRD' },
    { codigo: 'GIS', aplica_uhe: true, expurgo_integral: true, destino_expurgo: 'HRD' },
    { codigo: 'GRE', aplica_uhe: true, expurgo_integral: true, destino_expurgo: 'HDCE' }
  ];
  const events = [
    // Mesmo UG + datas com 4 tipos de hora diferentes -> devem consolidar na mesma linha
    {
      ug: 1, tipo_codigo: 'MPP1', campo_impacto: 'HDP',
      data_inicio: '2026-11-01', data_fim: '2026-11-30',
      classificacao: 'GIM', horas_brutas: 120, expurgo_horas: 40, destino_expurgo: 'HRD',
      retorno_diario: false, descricao: 'Preventiva', origem: 'Plano Oficial'
    },
    {
      ug: 1, tipo_codigo: 'HDF', campo_impacto: 'HDF',
      data_inicio: '2026-11-01', data_fim: '2026-11-30',
      classificacao: 'GUM', horas_brutas: 12.345678, expurgo_horas: 0,
      retorno_diario: false, descricao: 'Saída forçada', origem: 'Simulado'
    },
    {
      ug: 1, tipo_codigo: 'HEDP', campo_impacto: 'HEDP',
      data_inicio: '2026-11-01', data_fim: '2026-11-30',
      classificacao: 'GUM', horas_brutas: 3.5, expurgo_horas: 0,
      retorno_diario: false, descricao: 'Restrição prog.', origem: 'Simulado'
    },
    {
      ug: 1, tipo_codigo: 'HEDF', campo_impacto: 'HEDF',
      data_inicio: '2026-11-01', data_fim: '2026-11-30',
      classificacao: 'GUM', horas_brutas: 1.25, expurgo_horas: 0,
      retorno_diario: false, descricao: 'Restrição forçada', origem: 'Simulado'
    },
    // Expurgo integral HRD (GIS)
    {
      ug: 2, tipo_codigo: 'BS', campo_impacto: 'HDP',
      data_inicio: '2026-12-01', data_fim: '2026-12-01',
      classificacao: 'GIS', horas_brutas: '', expurgo_horas: 0,
      retorno_diario: false, descricao: 'Black Start', origem: 'Plano Oficial'
    },
    // Expurgo integral HDCE (GRE)
    {
      ug: 2, tipo_codigo: 'OUTROS', campo_impacto: 'HDP',
      data_inicio: '2026-12-05', data_fim: '2026-12-05',
      classificacao: 'GRE', horas_brutas: 10.5, expurgo_horas: 10.5, destino_expurgo: 'HDCE',
      retorno_diario: false, descricao: 'Queda útil', origem: 'Simulado'
    },
    // Zero explícito em HDF
    {
      ug: 3, tipo_codigo: 'HDF', campo_impacto: 'HDF',
      data_inicio: '2026-12-10', data_fim: '2026-12-10',
      classificacao: 'GUM', horas_brutas: 0, expurgo_horas: 0,
      retorno_diario: false, descricao: 'Sem impacto', origem: 'Simulado'
    }
  ];

  const buffer = await buildFidEventsWorkbookBuffer({
    usina: { usina: 'Ilha Solteira', sigla: 'ILS' },
    ugs,
    tiposManutencao: [{ code: 'MPP1' }, { code: 'BS' }],
    classificacoesOns,
    events,
    includeOrigin: true
  });

  // Confere cabeçalhos e consolidação das linhas no XLSX gerado
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const headerValues = [];
  ws.getRow(8).eachCell({ includeEmpty: false }, (cell) => headerValues.push(cell.value));
  assert.deepEqual(headerValues, [
    'Usina', 'UG', 'Tipo', 'Classif.', 'Início', 'Término', 'Dias', 'Ret. diário',
    'HDP (h)', 'HDF (h)', 'HEDP (h)', 'HEDF (h)', 'HRD (h)', 'HDCE (h)', 'Descrição', 'Origem'
  ]);

  // Linha 9: UG-01 consolidada com HDP=80, HDF=12.345678, HEDP=3.5, HEDF=1.25, HRD=40, HDCE=null
  const r9 = ws.getRow(9);
  assert.equal(r9.getCell(1).value, 'Ilha Solteira');
  assert.equal(r9.getCell(2).value, 'UG-01');
  assert.equal(r9.getCell(3).value, 'MPP1');
  assert.equal(r9.getCell(4).value, 'GIM');
  assert.equal(r9.getCell(9).value, 80);
  assert.equal(r9.getCell(10).value, 12.345678);
  assert.equal(r9.getCell(11).value, 3.5);
  assert.equal(r9.getCell(12).value, 1.25);
  assert.equal(r9.getCell(13).value, 40);
  assert.equal(r9.getCell(14).value, null);
  assert.equal(r9.getCell(16).value, 'Plano Oficial + Simulado');

  // Linha 10: UG-02 GIS -> HRD=24, HDP=null
  const r10 = ws.getRow(10);
  assert.equal(r10.getCell(9).value, null);
  assert.equal(r10.getCell(13).value, 24);
  assert.equal(r10.getCell(14).value, null);

  // Linha 11: UG-02 GRE -> HDCE=10.5
  const r11 = ws.getRow(11);
  assert.equal(r11.getCell(13).value, null);
  assert.equal(r11.getCell(14).value, 10.5);

  // Linha 12: UG-03 zero explícito em HDF
  const r12 = ws.getRow(12);
  assert.equal(r12.getCell(9).value, null);
  assert.equal(r12.getCell(10).value, 0);

  // Reimporta e verifica reconstrução fiel de todos os 7 eventos
  const parsed = await parseFidEventsWorkbookBuffer(buffer, { ugs, classificacoesOns });
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.items.length, 7);

  const ug1Items = parsed.items.filter((i) => i.ug === '1');
  assert.equal(ug1Items.length, 4);
  const hdpEv = ug1Items.find((i) => i.campo_impacto === 'HDP');
  assert.equal(hdpEv.horas_brutas, '120');
  assert.equal(hdpEv.expurgo_horas, 40);
  assert.equal(hdpEv.destino_expurgo, 'HRD');
  assert.equal(ug1Items.find((i) => i.campo_impacto === 'HDF').horas_brutas, '12.345678');
  assert.equal(ug1Items.find((i) => i.campo_impacto === 'HEDP').horas_brutas, '3.5');
  assert.equal(ug1Items.find((i) => i.campo_impacto === 'HEDF').horas_brutas, '1.25');

  const ug2Items = parsed.items.filter((i) => i.ug === '2');
  assert.equal(ug2Items.length, 2);
  assert.equal(ug2Items[0].horas_brutas, '24');
  assert.equal(ug2Items[0].expurgo_horas, 24);
  assert.equal(ug2Items[0].destino_expurgo, 'HRD');
  assert.equal(ug2Items[1].horas_brutas, '10.5');
  assert.equal(ug2Items[1].expurgo_horas, 10.5);
  assert.equal(ug2Items[1].destino_expurgo, 'HDCE');

  const ug3Items = parsed.items.filter((i) => i.ug === '3');
  assert.equal(ug3Items.length, 1);
  assert.equal(ug3Items[0].campo_impacto, 'HDF');
  assert.equal(ug3Items[0].horas_brutas, '0');
});

test('multi-hour import handles blank auto-duration, both HRD+HDCE on one row, and negative hour warnings', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Manutencoes');
  ws.addRow(['Usina', 'UG', 'Tipo', 'Classif.', 'Início', 'Término', 'HDP (h)', 'HDF (h)', 'HEDP (h)', 'HEDF (h)', 'HRD (h)', 'HDCE (h)', 'Descrição']);
  // Todas as colunas de hora em branco -> duração automática
  ws.addRow(['Ilha Solteira', 'UG-01', 'MPP1', 'GUM', '2026-12-01', '2026-12-02', null, null, null, null, null, null, 'Auto']);
  // HDP + HRD + HDCE na mesma linha
  ws.addRow(['Ilha Solteira', 'UG-02', 'MOD', 'GIM', '2026-12-01', '2026-12-10', 48, null, null, null, 120, 24, 'Misto']);
  // Hora negativa em HDF -> aviso e linha ignorada
  ws.addRow(['Ilha Solteira', 'UG-01', 'HDF', 'GUM', '2026-12-03', '2026-12-03', null, -2, null, null, null, null, 'Inválido']);
  const buffer = await wb.xlsx.writeBuffer();

  const parsed = await parseFidEventsWorkbookBuffer(Buffer.from(buffer));
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /HDF/);
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].horas_brutas, '');
  assert.equal(parsed.items[0].campo_impacto, 'HDP');
  assert.equal(parsed.items[1].horas_brutas, '168');
  assert.equal(parsed.items[1].expurgo_horas, 120);
  assert.equal(parsed.items[1].destino_expurgo, 'HRD');
  assert.equal(parsed.items[2].horas_brutas, '24');
  assert.equal(parsed.items[2].expurgo_horas, 24);
  assert.equal(parsed.items[2].destino_expurgo, 'HDCE');
});

test('Excel export and re-import round-trip handles 10000 events with range data validations', async () => {
  const baseDateMs = Date.UTC(2026, 11, 1);
  const events = Array.from({ length: LIMITS.events }, (_, i) => {
    const dayOffset = Math.floor(i / 20);
    const iso = new Date(baseDateMs + dayOffset * 86400000).toISOString().slice(0, 10);
    return {
      ug: String((i % 20) + 1),
      tipo_codigo: 'MPP1',
      campo_impacto: 'HDP',
      data_inicio: iso,
      data_fim: iso,
      classificacao: 'GUM',
      horas_brutas: 24,
      expurgo_horas: 0,
      retorno_diario: false,
      descricao: `Ev ${i + 1}`
    };
  });
  const buffer = await buildFidEventsWorkbookBuffer({
    usina: { usina: 'Ilha Solteira', sigla: 'ILS' },
    ugs: Array.from({ length: 20 }, (_, i) => ({ ug: i + 1 })),
    tiposManutencao: [{ code: 'MPP1' }],
    classificacoesOns: [{ codigo: 'GUM', aplica_uhe: true }],
    events,
    includeOrigin: true
  });
  const parsed = await parseFidEventsWorkbookBuffer(buffer, {
    ugs: Array.from({ length: 20 }, (_, i) => ({ ug: i + 1 })),
    classificacoesOns: [{ codigo: 'GUM', aplica_uhe: true }]
  });
  assert.equal(parsed.items.length, LIMITS.events);
  assert.equal(parsed.warnings.length, 0);
});

test('Monthly projection Excel export formats table like UI with 6 decimals for TEIFa, TEIP, IDs and FIDs', async () => {
  const sampleRows = [
    {
      mes: '2026-11',
      mes_referencia_contabil: '2026-12',
      mes_inicio_historico: '2021-12',
      mes_excluido: '2021-11',
      hdp_mes: 0,
      expurgo_ons: 0,
      simulado: 0,
      teifa: 0.00060123,
      teip: 0.01864123,
      id_verificado: 0.98077123,
      id_referencia: 0.94584,
      fid_bruto: 1.03693144,
      fid_mra: 1
    },
    {
      mes: '2027-01',
      mes_referencia_contabil: '2027-02',
      mes_inicio_historico: '2022-02',
      mes_excluido: '2022-01',
      hdp_mes: 96,
      expurgo_ons: 72,
      simulado: 24.5,
      teifa: 0.00059876,
      teip: 0.05612345,
      id_verificado: 0.94331111,
      id_referencia: 0.94584,
      fid_bruto: 0.99732630,
      fid_mra: 0.99732630
    },
    {
      mes: '2027-02',
      mes_referencia_contabil: '2027-03',
      mes_inicio_historico: '2022-03',
      mes_excluido: '2022-02',
      hdp_mes: 144,
      expurgo_ons: 0,
      simulado: 48,
      teifa: 0.00123456,
      teip: 0.08123456,
      id_verificado: 0.91763088,
      id_referencia: 0.94584,
      fid_bruto: 0.97017559,
      fid_mra: 0.97017559
    }
  ];

  const buffer = await buildFidProjectionWorkbookBuffer({
    usina: { usina: 'Ilha Solteira', sigla: 'ILS' },
    subtitle: 'UHE Ilha Solteira (ILS) · 3 meses',
    rows: sampleRows
  });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  assert.ok(ws, 'worksheet should exist');
  assert.equal(ws.getCell('A2').value, 'PROJEÇÃO MENSAL PONDERADA POR POTÊNCIA');
  assert.equal(ws.getCell('A3').value, 'Resultado Mês a Mês da Janela Móvel de 60 Meses');
  assert.equal(ws.getCell('A4').value, 'UHE Ilha Solteira (ILS) · 3 meses');

  // Header row (row 6) matches the 13 columns of the UI table
  assert.deepEqual(
    Array.from({ length: 13 }, (_, i) => ws.getRow(6).getCell(i + 1).value),
    [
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
    ]
  );

  // Row 7 (OK, FID >= 1)
  const r7 = ws.getRow(7);
  assert.equal(r7.getCell(1).value, '11/2026');
  assert.equal(r7.getCell(1).font.bold, true);
  assert.equal(r7.getCell(2).value, '12/2026');
  assert.equal(r7.getCell(3).value, '12/2021–11/2026');
  assert.equal(r7.getCell(4).value, '11/2021');
  assert.equal(r7.getCell(8).numFmt, '0.000000%');
  assert.equal(r7.getCell(9).numFmt, '0.000000%');
  assert.equal(r7.getCell(10).numFmt, '0.000000%');
  assert.equal(r7.getCell(10).font.bold, true);
  assert.equal(r7.getCell(11).numFmt, '0.000000%');
  assert.equal(r7.getCell(12).numFmt, '0.000000');
  assert.equal(r7.getCell(13).numFmt, '0.000000');
  assert.equal(r7.getCell(12).fill.fgColor.argb, 'FFE4F5ED');
  assert.equal(r7.getCell(13).font.color.argb, 'FF0B7A4B');
  assert.equal(r7.getCell(8).value, 0.00060123);
  assert.equal(r7.getCell(12).value, 1.03693144);

  // Row 8 (Warn: 0.99 <= FID < 1, expurgo > 0 green)
  const r8 = ws.getRow(8);
  assert.equal(r8.getCell(6).value, 72);
  assert.equal(r8.getCell(6).font.color.argb, 'FF0B7A4B');
  assert.equal(r8.getCell(1).fill.fgColor.argb, 'FFFDF2F2');
  assert.equal(r8.getCell(12).fill.fgColor.argb, 'FFFFF1DF');
  assert.equal(r8.getCell(13).font.color.argb, 'FFC9372C');

  // Row 9 (Danger: FID < 0.99)
  const r9 = ws.getRow(9);
  assert.equal(r9.getCell(12).fill.fgColor.argb, 'FFFDECEA');
  assert.equal(r9.getCell(12).font.color.argb, 'FFB42318');

  // Second worksheet: Matriz ID (Ano × Mês) by Competência with up to 6 decimal places
  assert.equal(wb.worksheets.length, 2);
  const wsMatrix = wb.worksheets[1];
  assert.equal(wsMatrix.name, 'Matriz ID ILS');
  assert.equal(wsMatrix.getCell('A2').value, 'MATRIZ ANUAL DE ÍNDICE DE DISPONIBILIDADE (ID VERIFICADO)');
  assert.equal(wsMatrix.getCell('A3').value, 'ID Verificado por Competência (Ano × Mês)');
  assert.equal(wsMatrix.getCell('A4').value, 'UHE Ilha Solteira (ILS) · 3 meses');
  assert.deepEqual(
    Array.from({ length: 13 }, (_, i) => wsMatrix.getRow(6).getCell(i + 1).value),
    ['Ano', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
  );

  const m2026 = wsMatrix.getRow(7);
  assert.equal(m2026.getCell(1).value, 2026);
  assert.equal(m2026.getCell(1).numFmt, '0');
  assert.equal(m2026.getCell(2).value, null);
  assert.equal(m2026.getCell(12).value, 0.980771);
  assert.equal(m2026.getCell(12).numFmt, '0.0#####');
  assert.equal(m2026.getCell(13).value, null);

  const m2027 = wsMatrix.getRow(8);
  assert.equal(m2027.getCell(1).value, 2027);
  assert.equal(m2027.getCell(2).value, 0.943311);
  assert.equal(m2027.getCell(2).numFmt, '0.0#####');
  assert.equal(m2027.getCell(3).value, 0.917631);
  assert.equal(m2027.getCell(4).value, null);
});

test('Annual ID matrix worksheet handles MM/YYYY dates, exact zero, fewer decimals, null IDs and ascending years', async () => {
  const buffer = await buildFidProjectionWorkbookBuffer({
    usina: { usina: 'Jupiá', sigla: 'JUP' },
    rows: [
      { mes: '03/2028', id_verificado: 0.95 },
      { mes: '2026-12', id_verificado: 0 },
      { mes: '2027-01', id_verificado: null },
      { mes: '02/2027', id_verificado: 0.987654321 }
    ]
  });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  assert.equal(wb.worksheets.length, 2);
  const wsMatrix = wb.worksheets[1];
  assert.equal(wsMatrix.name, 'Matriz ID JUP');

  assert.equal(wsMatrix.getRow(7).getCell(1).value, 2026);
  assert.equal(wsMatrix.getRow(7).getCell(13).value, 0);
  assert.equal(wsMatrix.getRow(7).getCell(13).numFmt, '0.0#####');

  assert.equal(wsMatrix.getRow(8).getCell(1).value, 2027);
  assert.equal(wsMatrix.getRow(8).getCell(2).value, null);
  assert.equal(wsMatrix.getRow(8).getCell(3).value, 0.987654);

  assert.equal(wsMatrix.getRow(9).getCell(1).value, 2028);
  assert.equal(wsMatrix.getRow(9).getCell(4).value, 0.95);
});

test('POST /api/fid-simulator/export-projection-excel returns styled XLSX attachment', async () => {
  const app = testHandler();
  const body = Buffer.from(JSON.stringify({
    cod_ceg: 'TEST',
    mes_base: '2026-11',
    rows: [{
      mes: '2026-11',
      mes_referencia_contabil: '2026-12',
      mes_inicio_historico: '2021-12',
      mes_excluido: '2021-11',
      hdp_mes: 0,
      expurgo_ons: 0,
      simulado: 0,
      teifa: 0.0006,
      teip: 0.01864,
      id_verificado: 0.98077,
      id_referencia: 0.94584,
      fid_bruto: 1.03693,
      fid_mra: 1
    }]
  }), 'utf8');

  const res = {
    headersSent: false,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    once() {},
    writeHead(code, extra = {}) {
      this.statusCode = code;
      this.headersSent = true;
      Object.entries(extra).forEach(([k, v]) => { this.headers[k.toLowerCase()] = v; });
    },
    end(chunk) { this.rawBody = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || ''); }
  };

  await app.handle(request('POST', '/api/fid-simulator/export-projection-excel', body), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(res.headers['content-disposition'], /Projecao_FID_Ilha_Solteira_2026-11\.xlsx/);
  assert.ok(res.rawBody.length > 500, 'XLSX buffer should be non-empty');

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.rawBody);
  assert.equal(wb.worksheets.length, 2);
  assert.equal(wb.worksheets[0].getRow(7).getCell(8).numFmt, '0.000000%');
  assert.equal(wb.worksheets[0].getRow(7).getCell(12).numFmt, '0.000000');
  assert.equal(wb.worksheets[1].getRow(7).getCell(12).value, 0.98077);
  assert.equal(wb.worksheets[1].getRow(7).getCell(12).numFmt, '0.0#####');
});

test('SQL repositories do not nest SELECT subqueries inside aggregate functions', () => {
  const repoFiles = [
    ...['fidOnsDataRepository.js', 'fidProductionRepository.js', 'fidScenarioRepository.js', 'fidSharingRepository.js']
      .map((file) => path.join(__dirname, '..', 'backend', 'repositories', file)),
    path.join(__dirname, '..', 'backend', 'repositories', 'mppSchedulerRepository.js')
  ];
  for (const filePath of repoFiles) {
    const source = fs.readFileSync(filePath, 'utf8');
    const aggregateRe = /\b(?:SUM|COUNT|AVG|MIN|MAX)\s*\(/gi;
    let match;
    while ((match = aggregateRe.exec(source))) {
      let depth = 1;
      let cursor = match.index + match[0].length;
      while (cursor < source.length && depth > 0) {
        if (source[cursor] === '(') depth++;
        else if (source[cursor] === ')') depth--;
        cursor++;
      }
      const aggregateCall = source.slice(match.index, cursor);
      assert.equal(
        /\bSELECT\b/i.test(aggregateCall),
        false,
        `Subquery inside SQL aggregate in ${path.basename(filePath)}: ${aggregateCall.replace(/\s+/g, ' ').slice(0, 140)}`
      );
    }
  }
});

test('commitSimulatedEventsToPlanning validates horasBrutas bounds and preserves exact fractional DIAS', async () => {
  const baseEvent = {
    unitId: 1,
    typeId: 11,
    start: '2026-12-01',
    end: '2026-12-01',
    classification: 'GUM',
    expurgoHoras: 0,
    retornoDiario: false,
    description: 'HDF'
  };

  await assert.rejects(
    commitSimulatedEventsToPlanning({ events: [{ ...baseEvent, horasBrutas: 25 }] }, { id: 1 }),
    (err) => err.statusCode === 400 && /excedem o limite de 24 h\/dia/i.test(err.message)
  );
  await assert.rejects(
    commitSimulatedEventsToPlanning({ events: [{ ...baseEvent, horasBrutas: -1 }] }, { id: 1 }),
    (err) => err.statusCode === 400 && /Horas brutas inválidas/i.test(err.message)
  );

  const repoSrc = fs.readFileSync(path.join(__dirname, '..', 'backend', 'repositories', 'fidProductionRepository.js'), 'utf8');
  assert.match(repoSrc, /dias = horasNum \/ \(retornoDiario \? 12 : 24\);/);
  const simJsSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'fid-simulator.js'), 'utf8');
  assert.match(simJsSrc, /const explicitHoras = optionalHours\(ev\.horas_brutas\);/);
});
