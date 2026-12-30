const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const ExcelJS = require('exceljs');

const authService = require('../backend/services/authorizationService');
const authRepo = require('../backend/repositories/authorizationRepository');
const db = require('../backend/config/database');
const fidSimRepo = require('../backend/repositories/fidSimulatorRepository');
const { handleSagerPreviewRequest } = require('../backend/controllers/sagerPreviewController');

async function buildXlsxBase64(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Planilha 1');
  ws.getRow(6).values = [
    'Unidade Geradora*', 'Estado Operativo*', 'Condição Operativa', 'Origem',
    'Disponibilidade', 'Data Início Verificada*', 'Hora Início Verificada*',
    'Excluir? (Sim/Não)', 'Novo Comentário ONS', 'Número ONS', 'Status (Preenchido pelo sistema)'
  ];
  rows.forEach((r, idx) => { ws.getRow(7 + idx).values = r; });
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const val of Object.values(obj)) deepFreeze(val);
  }
  return obj;
}

test('Autorização SAGER bloqueia ADMIN sem concessão explícita e respeita escopo por UHE', async (t) => {
  // ADMIN sem SAGER_IMPORTAR na tabela RBAC -> sagerPlantIds vazio -> 403!
  t.mock.method(authRepo, 'listUserPermissions', async () => []);
  const adminAccess = await authService.loadSagerAuthorization({ id: '1', admin: true });
  assert.deepEqual(adminAccess.sagerPlantIds, []);
  assert.equal(authService.canExplicit(adminAccess, 'ENGENHARIA', 'SAGER_IMPORTAR', null, 'PREVIA_SAGER'), false);

  // Usuário comum com SAGER_IMPORTAR na UHE 1 mas SEM KPIS/VISUALIZAR na UHE 1 -> negado!
  t.mock.method(authRepo, 'listUserPermissions', async () => [
    { application: 'ENGENHARIA', module: 'PREVIA_SAGER', plantId: 1, permission: 'SAGER_IMPORTAR' }
  ]);
  const noViewAccess = await authService.loadSagerAuthorization({ id: '2', admin: false });
  assert.deepEqual(noViewAccess.sagerPlantIds, []);

  // Usuário comum com Disponibilidade/VISUALIZAR (UHE 1 e 2) + SAGER_IMPORTAR apenas na UHE 1 -> somente [1]
  t.mock.method(authRepo, 'listUserPermissions', async () => [
    { application: 'ENGENHARIA', module: 'DESEMPENHO_DISPONIBILIDADE', plantId: 1, permission: 'VISUALIZAR' },
    { application: 'ENGENHARIA', module: 'DESEMPENHO_DISPONIBILIDADE', plantId: 2, permission: 'VISUALIZAR' },
    { application: 'ENGENHARIA', module: 'PREVIA_SAGER', plantId: 1, permission: 'SAGER_IMPORTAR' }
  ]);
  const scopedAccess = await authService.loadSagerAuthorization({ id: '3', admin: false });
  assert.deepEqual(scopedAccess.sagerPlantIds, [1]);

  // ADMIN com concessão explícita SAGER_IMPORTAR na UHE 2 -> somente [2]
  t.mock.method(authRepo, 'listUserPermissions', async () => [
    { application: 'ENGENHARIA', module: 'PREVIA_SAGER', plantId: 2, permission: 'SAGER_IMPORTAR' }
  ]);
  const adminGranted = await authService.loadSagerAuthorization({ id: '1', admin: true });
  assert.deepEqual(adminGranted.sagerPlantIds, [2]);
});

test('Endpoint POST /api/forecast/sager/preview aplica escopo UHE, rejeita sem permissão e não executa escrita SQL', async (t) => {
  let sqlWrites = 0;
  t.mock.method(db, 'getPool', async () => ({
    request: () => ({
      input() { return this; },
      async query(sqlText) {
        if (/\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP)\b/i.test(sqlText)) {
          sqlWrites += 1;
        }
        return { recordset: [], recordsets: [] };
      }
    })
  }));

  // 1. ADMIN sem concessão -> 403
  t.mock.method(authRepo, 'listUserPermissions', async () => []);
  const reqDenied = Readable.from([Buffer.from(JSON.stringify({}))]);
  reqDenied.method = 'POST';
  reqDenied.auth = { id: '1', admin: true };
  await assert.rejects(
    handleSagerPreviewRequest(reqDenied, {}, new URL('/api/forecast/sager/preview', 'http://localhost'), () => {}),
    (err) => err.statusCode === 403
  );

  // 2. Usuário autorizado apenas para STO (plantId 10) envia arquivo contendo STO + GAR -> GAR não vaza!
  t.mock.method(authRepo, 'listUserPermissions', async () => [
    { application: 'ENGENHARIA', module: 'DESEMPENHO_DISPONIBILIDADE', plantId: 10, permission: 'VISUALIZAR' },
    { application: 'ENGENHARIA', module: 'PREVIA_SAGER', plantId: 10, permission: 'SAGER_IMPORTAR' }
  ]);
  t.mock.method(fidSimRepo, 'getFidSimulatorData', async ({ allowedPlantIds }) => {
    assert.deepEqual(allowedPlantIds, [10]);
    return {
      mes_base: '2026-11',
      gerado_utc: '2026-12-01T00:00:00Z',
      sql_conectado: true,
      usinas: [{ cod_ceg: 'UHE.PH.GO.028758-0.01', plantId: 10, sigla: 'STO', usina: 'Salto', id_referencia: 0.94582 }],
      ugs: [
        { cod_ceg: 'UHE.PH.GO.028758-0.01', unitId: 101, ug: 1, unitName: 'UG01', potencia_mw: 58 },
        { cod_ceg: 'UHE.PH.GO.028758-0.01', unitId: 102, ug: 2, unitName: 'UG02', potencia_mw: 58 }
      ],
      horas: [
        { cod_ceg: 'UHE.PH.GO.028758-0.01', data: '2026-11', ug: 1, potencia_ug_mw: 58 },
        { cod_ceg: 'UHE.PH.GO.028758-0.01', data: '2026-11', ug: 2, potencia_ug_mw: 58 }
      ],
      mensal: [],
      manutencoes_eventos: []
    };
  });

  const fileBase64 = await buildXlsxBase64([
    ['GOUHST_13P8_UG1', 'LIG', 'NOR', '', '58,000', '01/12/2026', '00:00', '', '', 'ONS-1', 'ESP -'],
    ['GOUHST_13P8_UG2', 'DPR', '', 'GUM', '0,000', '01/12/2026', '00:00', '', '', 'ONS-2', 'ESP -'],
    ['GOUHST_13P8_UG2', 'LIG', 'NOR', '', '58,000', '10/12/2026', '00:00', '', '', 'ONS-3', 'CON -'],
    ['SCGAR_13P8_UG1', 'LIG', 'NOR', '', '63,000', '01/12/2026', '00:00', '', '', 'ONS-4', 'ESP -']
  ]);

  const body = {
    fileName: 'SAGER_MUG_20261228-1327.xlsx',
    fileBase64,
    cutoff: '2026-12-20T00:00:00-03:00',
    cutoffConfirmed: true,
    // Tentativa maliciosa de elevação pelo payload deve ser ignorada
    allowedPlantIds: [1, 2, 10, 99],
    admin: true
  };
  const reqOk = Readable.from([Buffer.from(JSON.stringify(body))]);
  reqOk.method = 'POST';
  reqOk.auth = { id: '3', admin: false };

  let responseOut = null;
  await handleSagerPreviewRequest(reqOk, {}, new URL('/api/forecast/sager/preview', 'http://localhost'), (_res, status, payload) => {
    responseOut = { status, payload };
  });

  assert.equal(responseOut.status, 200);
  assert.equal(responseOut.payload.preview, true);
  assert.equal(responseOut.payload.month, '2026-12');
  assert.equal(responseOut.payload.unitHours.length, 2);
  assert.ok(responseOut.payload.unitHours.every((u) => u.sigla === 'STO'));
  assert.ok(!JSON.stringify(responseOut.payload).includes('GAR'));
  assert.equal(sqlWrites, 0);
});

test('Overlay puro não muta dados oficiais, recalcula janela 60m/CTG e cache rejeita snapshot expirado ou adulterado', async () => {
  const { horasMes, moverMes } = await import('../public/js/fid-engine.mjs');
  const { buildEffectiveForecastContext } = await import('../public/js/forecast-sager-overlay.mjs');
  const { validateCachedSnapshot } = await import('../public/js/forecast-sager-cache.mjs');

  const base = '2026-11';
  const ceg = 'UHE.PH.GO.028758-0.01';
  const mensal = Array.from({ length: 60 }, (_, idx) => {
    const mes = moverMes(base, idx - 59);
    const dp = 116 * horasMes(mes);
    return { cod_ceg: ceg, mes, mes_valido: true, numerador_teifa: 0, denominador_teifa: dp, numerador_teip: 0, denominador_teip: dp };
  });

  const officialChartData = deepFreeze({
    mes_base: base,
    sql_conectado: true,
    usinas: [{ cod_ceg: ceg, plantId: 10, sigla: 'STO', usina: 'Salto', id_referencia: 0.95 }],
    ugs: [
      { cod_ceg: ceg, ug: 1, unitName: 'UG01', potencia_mw: 58 },
      { cod_ceg: ceg, ug: 2, unitName: 'UG02', potencia_mw: 58 }
    ],
    horas: [
      { cod_ceg: ceg, data: base, ug: 1, potencia_ug_mw: 58 },
      { cod_ceg: ceg, data: base, ug: 2, potencia_ug_mw: 58 }
    ],
    mensal,
    manutencoes_mensal: []
  });

  const officialForecastData = deepFreeze({
    year: 2026,
    currentYear: 2026,
    years: [2026],
    projectedMonths: ['DEZ'],
    id: [{ ORDEM: 1, UHE_ID: 10, UHE: 'Salto', UHE_SIGLA: 'STO', NOV: 1.0, DEZ: 1.0, '100%': 0.95 }],
    fid: [{ ORDEM: 1, UHE_ID: 10, UHE: 'Salto', UHE_SIGLA: 'STO', NOV: 1 / 0.95, DEZ: 1 / 0.95, '100%': 1.0 }],
    ctg: [
      { KPI: 'ID', NOV: 1.0, DEZ: 1.0, '100%': 0.95 },
      { KPI: 'FID', NOV: 1 / 0.95, DEZ: 1 / 0.95, '100%': 1.0 }
    ]
  });

  const snapshot = {
    schemaVersion: 1,
    modelVersion: 'adaptive-v1',
    scopeKey: 'abc',
    permissionScopeHash: 'hash1',
    month: '2026-12',
    cutoff: '2026-12-20T00:00:00-03:00',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    source: { fileName: 'test.xlsx', sha256: '1234567890abcdef' },
    coverage: { plantCount: 1, unitCount: 2, partial: false },
    unitHours: [
      {
        cod_ceg: ceg, plantId: 10, ug: 1, potencia_ug_mw: 58,
        observed: { HP: 456, HS: 456, HRD: 0, HDCE: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0 },
        projected: { HP: 288, HS: 288, HRD: 0, HDCE: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0 },
        total: { HP: 744, HS: 744, HRD: 0, HDCE: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0 }
      },
      {
        cod_ceg: ceg, plantId: 10, ug: 2, potencia_ug_mw: 58,
        observed: { HP: 456, HS: 0, HRD: 0, HDCE: 0, HDP: 456, HDF: 0, HEDP: 0, HEDF: 0 },
        projected: { HP: 288, HS: 288, HRD: 0, HDCE: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0 },
        total: { HP: 744, HS: 288, HRD: 0, HDCE: 0, HDP: 456, HDF: 0, HEDP: 0, HEDF: 0 }
      }
    ],
    mensal: [{ cod_ceg: ceg, plantId: 10, mes: '2026-12', mes_valido: true }]
  };

  const ctx = buildEffectiveForecastContext({ officialForecastData, officialChartData, snapshot });
  assert.equal(ctx.active, true);
  // Mês anterior (NOV) e metas preservados integralmente
  assert.equal(ctx.effectiveForecastData.id[0].NOV, 1.0);
  assert.equal(ctx.effectiveForecastData.id[0]['100%'], 0.95);
  // Mês simulado (DEZ) recalculado com 456h de HDP na UG2 -> ID < 1.0 e CTG coerente
  assert.ok(ctx.effectiveForecastData.id[0].DEZ < 1.0);
  assert.equal(ctx.effectiveForecastData.ctg[0].DEZ, ctx.effectiveForecastData.id[0].DEZ);
  // Fontes oficiais intocadas
  assert.equal(officialForecastData.id[0].DEZ, 1.0);
  assert.equal(officialChartData.manutencoes_mensal.length, 0);

  // Validação de cache local
  assert.equal(validateCachedSnapshot(snapshot, {
    expectedScopeKey: 'abc',
    expectedPermissionScopeHash: 'hash1',
    expectedOfficialBaseMonth: '2026-11',
    allowedPlantIds: [10]
  }).valid, true);

  // Rejeita competência já homologada
  assert.equal(validateCachedSnapshot(snapshot, {
    expectedOfficialBaseMonth: '2026-12'
  }).reason, 'COMPETENCE_HOMOLOGATED');

  // Rejeita expirado
  assert.equal(validateCachedSnapshot({
    ...snapshot,
    expiresAt: new Date(Date.now() - 1000).toISOString()
  }).reason, 'EXPIRED');

  // Rejeita UHE não autorizada no cache
  assert.equal(validateCachedSnapshot(snapshot, {
    allowedPlantIds: [99]
  }).reason, 'UNAUTHORIZED_PLANT_IN_CACHE');
});

test('Página existente /forecast.html contém botão SAGER oculto inicialmente no cabeçalho e modal local', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'forecast.html'), 'utf8');
  assert.match(html, /id="forecast-sager-header-actions"[^>]*hidden/);
  assert.match(html, /id="btn-sager-preview"[^>]*hidden/);
  assert.match(html, /id="sager-preview-dialog"/);
  assert.match(html, /id="sager-cutoff-confirm"/);
});

test('inspeção temporária reusa o parse apenas no escopo autorizado', () => {
  const { storeInspection, getInspection } = require('../backend/services/sagerInspectionCache');
  const parsed = { competence: '2026-11', events: [{ unitNumber: 1 }] };
  const inspectionId = storeInspection('user-1-plants-9', parsed);
  assert.ok(inspectionId);
  assert.equal(getInspection(inspectionId, 'user-2-plants-9'), null);
  assert.equal(getInspection(inspectionId, 'user-1-plants-8'), null);
  const cached = getInspection(inspectionId, 'user-1-plants-9');
  assert.deepEqual(cached, parsed);
  cached.events[0].unitNumber = 2;
  assert.deepEqual(getInspection(inspectionId, 'user-1-plants-9'), parsed);
});
