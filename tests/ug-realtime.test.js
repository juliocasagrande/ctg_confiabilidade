const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { referenceDate, matchUnit, calculatePiFactor, buildManualHoursAdjustment } = require('../backend/services/ugRealtimeModel');

const origin = Date.parse('2020-01-01T00:00:00Z') / 1000;
const unit = { unitId: 1, plantId: 1, plantAcronym: 'ILS', numeroUg: 1,
  modoCalculo: 'PI', fatorUtilizacao: 0.6, fatorPi: null, hasConfiguredFactor: true,
  mpp2Termino: '2020-01-01', factorVersion: '2026-12-03T12:00:00.1234567' };
const reading = (op = 100, stopped = 0, extras = {}) => ({ tag: 'ILS_UG1', site: 'ILS', number: 1,
  status: 'operacao', seconds: { operacao: op, parada: stopped, indefinido: 0, invalidos: 0, sem_monitoramento: 0, ...extras } });
const snapshot = hours => ({ started: 100, covered_until: origin + hours * 3600, connection: 'live' });
function seeded() {
  const seed = calculatePiFactor(unit, reading(), snapshot(100));
  return { ...unit, piBaseline: seed.baseline, fatorPi: seed.factor,
    piUpdatedAt: new Date((origin + 100 * 3600) * 1000).toISOString() };
}
test('manual inicial gera saldo histórico; horas novas são somadas sem importar o percentual da sessão', () => {
  const seed = calculatePiFactor(unit, reading(99999), snapshot(100));
  assert.equal(seed.issue, null);
  assert.equal(seed.operatingHours, 60);
  assert.equal(seed.totalHours, 100);
  assert.equal(seed.factor, 0.6);
  const later = calculatePiFactor({ ...unit, piBaseline: seed.baseline }, reading(99999 + 36000), snapshot(110));
  assert.equal(later.operatingHours, 70);
  assert.equal(later.totalHours, 110);
  assert.equal(later.factor, 70 / 110);
});
test('parada aumenta denominador, sem alterar horas em operação; MPP0/MPP1 não mudam referência', () => {
  const result = calculatePiFactor({ ...seeded(), mpp1Termino: '2025-12-01' }, reading(100, 36000), snapshot(110));
  assert.equal(result.operatingHours, 60);
  assert.equal(result.factor, 60 / 110);
  assert.equal(referenceDate({ mpp0Termino: '2026-01-01', mpp1Termino: '2025-01-01', mpp2Termino: '2020-01-01', modTermino: '2021-01-01' }), '2021-01-01');
});
test('repetir uma fotografia não duplica horas e reiniciar aplicação preserva a base', () => {
  const first = calculatePiFactor(seeded(), reading(3700), snapshot(101));
  const restored = { ...unit, piBaseline: JSON.parse(JSON.stringify(first.baseline)), fatorPi: first.factor };
  const second = calculatePiFactor(restored, reading(3700), snapshot(101));
  assert.equal(second.factor, first.factor);
  assert.equal(second.operatingHours, first.operatingHours);
});
test('lacunas, indefinições e qualidade inválida não contam como parada e mantêm coleta contínua', () => {
  for (const bucket of ['sem_monitoramento', 'invalidos', 'indefinido']) {
    const duringGap = calculatePiFactor(seeded(), reading(100, 0, { [bucket]: 3600 }), snapshot(101));
    assert.equal(duringGap.issue, null);
    assert.equal(duringGap.factor, 0.6);
    assert.equal(duringGap.totalHours, 100);
    assert.equal(duringGap.operatingHours, 60);
    assert.equal(duringGap.gapSeconds, 3600);
    const resumed = calculatePiFactor(seeded(), reading(3700, 0, { [bucket]: 3600 }), snapshot(102));
    assert.equal(resumed.issue, null);
    assert.equal(resumed.totalHours, 101);
    assert.equal(resumed.operatingHours, 61);
    assert.equal(resumed.factor, 61 / 101);
  }
});
test('congelamento em coleta obsoleta, reinício de contadores, troca de referência e ausência de configuração', () => {
  assert.equal(calculatePiFactor(seeded(), reading(), { ...snapshot(101), connection: 'stale' }).issue, 'waiting_pi');
  assert.equal(calculatePiFactor(seeded(), reading(0), snapshot(101)).issue, 'counter_reset');
  assert.equal(calculatePiFactor(seeded(), reading(), { ...snapshot(100), started: 200 }).issue, 'counter_reset');
  assert.equal(calculatePiFactor({ ...seeded(), modTermino: '2020-01-02' }, reading(), snapshot(100)).issue, 'reference_changed');
  assert.equal(calculatePiFactor({ ...unit, hasConfiguredFactor: false }, reading(), snapshot(100)).issue, 'missing_manual_factor');
  assert.equal(calculatePiFactor({ ...unit, mpp2Termino: null }, reading(), snapshot(100)).issue, 'missing_reference');
  assert.equal(calculatePiFactor({ ...seeded(), piBaseline: { invalid: true } }, reading(), snapshot(100)).issue, 'counter_reset');
  assert.equal(calculatePiFactor(unit, { ...reading(), status: 'invalidos' }, snapshot(100)).issue, 'waiting_pi');
});
test('modo manual mantém fator cadastrado mesmo com PI disponível; AUTO usa horímetro existente', () => {
  assert.equal(calculatePiFactor({ ...unit, modoCalculo: 'MANUAL' }, reading(), snapshot(100)).factor, 0.6);
  assert.equal(calculatePiFactor({ ...unit, modoCalculo: 'AUTO', fatorEfetivo: 0.75 }, reading(), snapshot(100)).factor, 0.75);
});
test('associação automática usa sigla e UG, recusa ambiguidade e não confunde auxiliares', () => {
  assert.equal(matchUnit(unit, [reading()]).tag, 'ILS_UG1');
  assert.equal(matchUnit({ ...unit, numeroUg: null }, [reading()]), null);
  assert.equal(matchUnit(unit, [reading(), reading()]), null);
  assert.equal(matchUnit({ ...unit, piTag: 'CUSTOM' }, [{ tag: 'CUSTOM' }, reading()]).tag, 'CUSTOM');
  assert.equal(matchUnit({ ...unit, piTag: 'MISSING' }, [reading()]), null);
});
test('comparação pondera por horas desde a referência, filtros não misturam populações', async () => {
  const { metrics, filteredUnits, plantsFrom } = await import('../public/js/ug-status-model.mjs');
  const units = [
    { plantId: 1, plantName: 'A', complexName: 'Polo A', unitName: 'UG1', status: 'operacao', factor: 0.5, totalHours: 100, seconds: { operacao: 3600 } },
    { plantId: 2, plantName: 'B', complexName: 'Polo B', unitName: 'UG2', status: 'parada', factor: 1, totalHours: 300, seconds: { operacao: 7200 } },
    { plantId: 3, plantName: 'C', complexName: 'Polo B', unitName: 'UGA', status: 'sem_dados', factor: 1, totalHours: null }
  ];
  assert.equal(metrics(units).factor, 0.875);
  assert.equal(metrics(units).hours, 3);
  assert.equal(metrics(units).unknown, 1);
  assert.equal(metrics(units).factorCount, 2);
  assert.equal(filteredUnits(units, { complex: 'Polo A' }).length, 1);
  assert.equal(filteredUnits(units, { plant: '2', status: 'parada', search: 'ug2' })[0].plantName, 'B');
  assert.equal(plantsFrom(units).length, 3);
});

function fakeService() {
  let sqlReads = 0, snapshots = 0, saves = 0;
  const timers = [];
  const context = {
    module: { exports: {} }, __dirname: path.resolve(__dirname, '../backend/services'), process: { env: {} },
    console, Date,
    setInterval(fn, ms) { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; },
    clearInterval() {},
    require(name) {
      if (name === 'node:util') return { promisify: fn => fn };
      if (name === 'node:child_process') return { execFile: async () => {
        snapshots++;
        return { stdout: JSON.stringify({ ...snapshot(100), units: [reading()] }) };
      } };
      if (name.includes('mppSchedulerRepository')) return { getMppConfiguration: async () => {
        sqlReads++; return { units: [unit, { ...unit, unitId: 2, plantId: 2 }] };
      } };
      if (name.includes('ugRealtimeRepository')) return { savePiReadings: async () => { saves++; } };
      if (name === './ugRealtimeModel') return require('../backend/services/ugRealtimeModel');
      return require(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../backend/services/ugRealtimeService.js'), 'utf8'), context);
  return { service: context.module.exports, timers, counts: () => ({ sqlReads, snapshots, saves }) };
}
test('servidor compartilha uma coleta entre usuários e filtra UHEs antes de responder', async () => {
  const { service, timers, counts } = fakeService();
  const [one, two, empty] = await Promise.all([
    service.getRealtimeStatus([1]), service.getRealtimeStatus([2]), service.getRealtimeStatus([])
  ]);
  assert.deepEqual(Array.from(one.units, row => row.plantId), [1]);
  assert.deepEqual(Array.from(two.units, row => row.plantId), [2]);
  assert.equal(empty.units.length, 0);
  assert.deepEqual(counts(), { sqlReads: 1, snapshots: 1, saves: 1 });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 30000);
  await service.getRealtimeStatus([1]);
  assert.equal(counts().snapshots, 1);
  service.stopRealtimeUpdates();
});
test('rota e página exigem ENGENHARIA/FATOR_UTILIZACAO_UGS (Supervisão leitura; Configuração edição)', async () => {
  const authContext = {
    module: { exports: {} },
    require: () => ({
      listUserPermissions: async () => [],
      getRecordPlant: async (_kind, id) => (Number(id) === 10 ? 7 : 8)
    })
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../backend/services/authorizationService.js'), 'utf8'), authContext);
  const auth = authContext.module.exports;
  assert.deepEqual({ ...auth.PAGE_APPLICATIONS['/ug-status.html'] }, { application: 'ENGENHARIA', module: 'FATOR_UTILIZACAO_UGS' });
  await assert.rejects(auth.authorizePage({ id: 5, admin: false }, '/ug-status.html'), error => error.statusCode === 403);

  const access = {
    admin: false,
    permissions: [{ application: 'ENGENHARIA', permission: 'VISUALIZAR', module: 'FATOR_UTILIZACAO_UGS', plantId: 7 }]
  };
  let allowed;
  let adjusted = null;
  const context = {
    module: { exports: {} },
    Buffer,
    require: name => name.includes('authorizationService')
      ? { ...auth, loadAuthorization: async () => access }
      : name.includes('ugRealtimeService')
        ? {
            getRealtimeStatus: async ids => { allowed = ids; return { units: [] }; },
            adjustUnitHours: async (unitId, payload) => { adjusted = { unitId, payload }; return { item: { unitId } }; }
          }
        : {}
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../backend/controllers/dashboardController.js'), 'utf8'), context);

  // Supervisão (VISUALIZAR) pode ler a UHE autorizada
  await context.module.exports.handleApiRequest({ method: 'GET', auth: {} }, {},
    new URL('http://localhost/api/ug-realtime'), () => {});
  assert.deepEqual(Array.from(allowed), [7]);

  // Supervisão (somente VISUALIZAR) NÃO pode ajustar horas manualmente (403)
  const makePutReq = (body) => ({
    method: 'PUT',
    auth: { id: 5 },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); }
  });
  await assert.rejects(
    context.module.exports.handleApiRequest(makePutReq({ horimeter: 12000 }), {},
      new URL('http://localhost/api/ug-realtime/units/10/hours'), () => {}),
    error => error.statusCode === 403
  );

  // Configuração (VISUALIZAR + EDITAR_HORAS) pode ajustar horas na UHE 7 (UG 10), mas não na UHE 8 (UG 11)
  access.permissions.push({ application: 'ENGENHARIA', permission: 'EDITAR_HORAS', module: 'FATOR_UTILIZACAO_UGS', plantId: 7 });
  let statusSent = null;
  await context.module.exports.handleApiRequest(makePutReq({ horimeter: 12345.5, operatingHours: 80 }), {},
    new URL('http://localhost/api/ug-realtime/units/10/hours'), (_res, code) => { statusSent = code; });
  assert.equal(statusSent, 200);
  assert.deepEqual({ unitId: adjusted.unitId, payload: { ...adjusted.payload } }, { unitId: 10, payload: { horimeter: 12345.5, operatingHours: 80 } });

  await assert.rejects(
    context.module.exports.handleApiRequest(makePutReq({ horimeter: 12345.5 }), {},
      new URL('http://localhost/api/ug-realtime/units/11/hours'), () => {}),
    error => error.statusCode === 403
  );

  // Permissão apenas em PLANEJAMENTO/GERAL não libera Fator Utilização UGs
  access.permissions = [{ application: 'PLANEJAMENTO', permission: 'VISUALIZAR', module: 'GERAL', plantId: 7 }];
  await assert.rejects(context.module.exports.handleApiRequest({ method: 'GET', auth: {} }, {},
    new URL('http://localhost/api/ug-realtime'), () => {}), error => error.statusCode === 403);
});

test('buildManualHoursAdjustment ajusta horímetro e horas em operação e realinha baseline PI', () => {
  const unitPi = { ...seeded(), horimetroAtual: 10000 };
  const liveSnap = snapshot(100);
  const liveReading = reading(100);

  // Ajuste manual reduzindo horímetro e alterando horas em operação (75h de 100h => fator 0.75)
  const adj = buildManualHoursAdjustment(unitPi, { horimeter: 9500.25, operatingHours: 75 }, liveSnap, liveReading);
  assert.equal(adj.hasHorimeter, true);
  assert.equal(adj.horimeter, 9500.25);
  assert.equal(adj.factor, 0.75);
  assert.equal(adj.piFactor, 0.75);
  assert.equal(adj.baseline.baseHorimeter, 9500.25);
  assert.equal(adj.baseline.operatingHours, 75);

  // Próxima leitura PI (+10h em operação) acumula sobre os valores ajustados manualmente
  const after = calculatePiFactor(
    { ...unitPi, horimetroAtual: adj.horimeter, fatorUtilizacao: adj.factor, fatorPi: adj.piFactor, piBaseline: adj.baseline },
    reading(100 + 36000),
    snapshot(110)
  );
  assert.equal(after.issue, null);
  assert.equal(after.horimeter, 9510.25);
  assert.equal(after.operatingHours, 85);
  assert.equal(after.totalHours, 110);
  assert.equal(after.factor, 85 / 110);

  // Validações de erro
  assert.throws(() => buildManualHoursAdjustment(unitPi, {}, liveSnap, liveReading), err => err.statusCode === 400);
  assert.throws(() => buildManualHoursAdjustment(unitPi, { horimeter: -1 }, liveSnap, liveReading), err => err.statusCode === 400);
  assert.throws(() => buildManualHoursAdjustment(unitPi, { operatingHours: 150 }, liveSnap, liveReading), err => err.statusCode === 400);
});

test('migration 022 cria módulo Fator Utilização UGs sob ENGENHARIA com perfis Supervisão e Configuração', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '../backend/migrations/022_add_fator_utilizacao_ugs_access.sql'), 'utf8');
  for (const token of [
    "'ENGENHARIA'",
    "'FATOR_UTILIZACAO_UGS'",
    "N'Fator Utilização UGs'",
    "'VISUALIZAR'",
    "'EDITAR_HORAS'",
    "'FATOR_UG_SUPERVISAO'",
    "N'Supervisão'",
    "'FATOR_UG_CONFIGURACAO'",
    "N'Configuração'"
  ]) {
    assert.match(sql, new RegExp(token));
  }
});

test('calculatePiFactor atualiza horímetro sem duplicar e referenceDate ignora MOD futura quando informado asOfIso', async () => {
  const unitWithHor = { ...unit, horimetroAtual: 10000, mpp2Termino: '2015-12-11', modTermino: '2027-07-01' };
  assert.equal(referenceDate(unitWithHor, '2026-12-03'), '2015-12-11');
  const seed = calculatePiFactor(unitWithHor, reading(1000), snapshot(100));
  assert.equal(seed.issue, null);
  assert.equal(seed.horimeter, 10000);
  const later = calculatePiFactor({ ...unitWithHor, piBaseline: seed.baseline }, reading(1000 + 7200), snapshot(102));
  assert.equal(later.horimeter, 10002);
  const repeat = calculatePiFactor({ ...unitWithHor, horimetroAtual: 10002, piBaseline: seed.baseline }, reading(1000 + 7200), snapshot(102));
  assert.equal(repeat.horimeter, 10002);

  const { buildDonutSegments, plantSummary } = await import('../public/js/ug-status-model.mjs');
  const segs = buildDonutSegments([
    { key: 'operacao', label: 'Op', count: 3, color: '#10b981' },
    { key: 'parada', label: 'Par', count: 1, color: '#64748b' }
  ]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].pct, 75);
  assert.equal(plantSummary({ id: 2, name: 'Ilha', acronym: 'ILS', complex: 'ILS', units: [{ status: 'operacao', horimeter: 100, factor: 0.8, totalHours: 10 }] }).operating, 1);

  const html = fs.readFileSync(path.resolve(__dirname, '../public/ug-status.html'), 'utf8');
  assert.equal(html.includes('Fator Utilização UGs'), true);
  const sidebar = fs.readFileSync(path.resolve(__dirname, '../public/js/sidebar.mjs'), 'utf8');
  assert.ok(sidebar.includes('href="/ug-status.html"><i data-local-icon="circle-gauge"'));
  assert.ok(html.includes('<details class="page-filters" open>'));
  assert.ok(html.includes('id="ug-page-filters"'));
  assert.equal(html.includes('ug-toolbar-card'), false);
  assert.equal(html.includes('planning-panel ug-toolbar-card'), false);
  assert.equal(html.includes('ug-detail-section planning-panel'), false);
  assert.equal(html.includes('ug-comparison planning-panel'), false);
});

test('Opção 1 calcula tempo real em memória e persiste SQL apenas no seeding, checkpoint alterado ou flush', async () => {
  let sqlReads = 0, snapshots = 0, saves = 0;
  let opSec = 100;
  let snapHour = 100;
  let fakeNow = (origin + 100 * 3600) * 1000;
  const dbUnit = { ...unit, horimetroAtual: 1000 };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])); }
    static now() { return fakeNow; }
  }
  const timers = [];
  const context = {
    module: { exports: {} },
    __dirname: path.resolve(__dirname, '../backend/services'),
    process: { env: { NODE_ENV: 'test', PI_SQL_CONFIG_TTL_MS: '900000', PI_SQL_SYNC_INTERVAL_MS: '3600000' } },
    console,
    Date: FakeDate,
    setInterval(fn, ms) { const t = { fn, ms, unref() {} }; timers.push(t); return t; },
    clearInterval() {},
    require(name) {
      if (name === 'node:util') return { promisify: fn => fn };
      if (name === 'node:child_process') return {
        execFile: async () => {
          snapshots++;
          return { stdout: JSON.stringify({ ...snapshot(snapHour), units: [reading(opSec)] }) };
        }
      };
      if (name.includes('mppSchedulerRepository')) return {
        getMppConfiguration: async () => {
          sqlReads++;
          return { units: [{ ...dbUnit }] };
        }
      };
      if (name.includes('ugRealtimeRepository')) return {
        savePiReadings: async (items) => {
          saves++;
          for (const it of items) {
            if (it.unitId === dbUnit.unitId) {
              dbUnit.fatorPi = it.factor;
              dbUnit.piBaseline = JSON.parse(it.baseline);
              dbUnit.piUpdatedAt = it.coveredAt;
              if (it.horimeter != null) dbUnit.horimetroAtual = it.horimeter;
            }
          }
        }
      };
      if (name === './ugRealtimeModel') return require('../backend/services/ugRealtimeModel');
      return require(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../backend/services/ugRealtimeService.js'), 'utf8'), context);
  const service = context.module.exports;

  // 1. Primeiro ciclo: sem baseline, lê SQL uma vez e grava baseline inicial uma vez
  const s1 = await service.getRealtimeStatus(null);
  assert.equal(sqlReads, 1);
  assert.equal(saves, 1);
  assert.equal(s1.units[0].horimeter, 1000);

  // 2. Ciclo seguinte (+35s): lê novo snapshot PI ao vivo em memória, zero leitura e zero escrita SQL
  fakeNow += 35000;
  opSec = 100 + 3600; // +1h em operação acumulada
  snapHour = 101;
  await timers[0].fn();
  const s2 = await service.getRealtimeStatus(null);
  assert.equal(snapshots, 2);
  assert.equal(sqlReads, 1);
  assert.equal(saves, 1);
  assert.equal(s2.units[0].horimeter, 1001);

  // 3. Flush explícito com delta relevante persiste no SQL sem reler config
  await service.flushRealtimeReadings();
  assert.equal(sqlReads, 1);
  assert.equal(saves, 2);

  // 4. Novo checkpoint após 1h sem mudança relevante não reescreve no SQL
  fakeNow += 3600000;
  await timers[0].fn();
  assert.equal(sqlReads, 2);
  assert.equal(saves, 2);

  // 5. Invalidação administrativa força nova leitura SQL no próximo ciclo
  service.invalidateMppConfigCache();
  fakeNow += 35000;
  await timers[0].fn();
  assert.equal(sqlReads, 3);
  assert.equal(saves, 2);
  service.stopRealtimeUpdates();
});

test('piso mínimo 0.0001 impede violação de constraint decimal(6,4) quando UG fica parada após MPP2', () => {
  const shortSeed = calculatePiFactor(
    { ...unit, fatorUtilizacao: 0.05 },
    reading(10, 0),
    { started: 100, covered_until: origin + 0.1 * 3600, connection: 'live' }
  );
  assert.equal(shortSeed.issue, null);
  const longStop = calculatePiFactor(
    { ...unit, fatorUtilizacao: 0.05, piBaseline: shortSeed.baseline },
    reading(10, 500 * 3600),
    { started: 100, covered_until: origin + 500.1 * 3600, connection: 'live' }
  );
  assert.equal(longStop.issue, null);
  assert.ok(longStop.operatingHours / longStop.totalHours < 0.00005);
  assert.equal(longStop.factor, 0.0001);
});
