const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_MPP_PARAMS,
  resolveEffectiveMppParams,
  resolveEffectiveFactorMeta,
  resolveEffectiveFactor,
  computeCalendarIntervalDays,
  calculateUnitMppSchedule
} = require('../backend/services/mppSchedulerEngine');

test('MPP0 ignora fator de utilização (sempre fixa em 2,5 anos = 21.900 h / 3 dias)', () => {
  const params = resolveEffectiveMppParams();
  const c100 = computeCalendarIntervalDays('MPP0', params, 1.0);
  const c50 = computeCalendarIntervalDays('MPP0', params, 0.5);
  assert.equal(c100.horasCalendario, 21900);
  assert.equal(c50.horasCalendario, 21900);
  assert.equal(c100.diasCalendario, c50.diasCalendario);
  assert.equal(params.MPP0.duracaoDias, 3);
  assert.equal(params.MPP0.usaFator, false);
});

test('MPP1 e MPP2 aplicam Horas = Intervalo / Fator de utilização', () => {
  const params = resolveEffectiveMppParams();
  assert.equal(computeCalendarIntervalDays('MPP1', params, 1.0).horasCalendario, 45000);
  assert.equal(computeCalendarIntervalDays('MPP1', params, 0.5).horasCalendario, 90000);
  assert.equal(computeCalendarIntervalDays('MPP1', params, 0.8).horasCalendario, 56250);
  assert.equal(computeCalendarIntervalDays('MPP2', params, 1.0).horasCalendario, 90000);
  assert.equal(computeCalendarIntervalDays('MPP2', params, 0.5).horasCalendario, 180000);
  assert.equal(DEFAULT_MPP_PARAMS.MPP1.duracaoDias, 15);
  assert.equal(DEFAULT_MPP_PARAMS.MPP2.duracaoDias, 60);
});

test('MPP2 zera contadores de MPP0, MPP1 e MPP2 e absorve MPP1 coincidente', () => {
  const unit = {
    plantId: 1,
    plantName: 'Jupiá',
    unitId: 41,
    unitName: 'UG-01',
    numeroUg: 1,
    ultimaManutencao: '2024-01-01',
    mpp0Termino: '2024-01-01',
    mpp1Termino: '2024-01-01',
    mpp2Termino: '2024-01-01',
    fatorUtilizacao: 1.0,
    modoCalculo: 'MANUAL'
  };

  // Janela longa (15 anos) para verificar ciclo completo até após a 1ª MPP2
  const events = calculateUnitMppSchedule(unit, {
    windowStart: '2025-01-01',
    windowEnd: '2039-12-31',
    tipos: ['MPP0', 'MPP1', 'MPP2']
  });

  const mpp2 = events.find((e) => e.tipo === 'MPP2');
  assert.ok(mpp2, 'Deve gerar MPP2 em ~2034');
  assert.equal(mpp2.duracaoDias, 60);
  // Verifica duração inclusiva (60 dias = fim - inicio + 1)
  const diffDays = Math.round((Date.parse(`${mpp2.end}T00:00:00Z`) - Date.parse(`${mpp2.start}T00:00:00Z`)) / 86400000) + 1;
  assert.equal(diffDays, 60);

  // Não deve haver MPP1 logo após a MPP2 em 2034 (pois MPP2 zerou o contador de MPP1!)
  const mpp1AfterMpp2 = events.find((e) => e.tipo === 'MPP1' && e.start >= mpp2.start);
  if (mpp1AfterMpp2) {
    const gapDays = (Date.parse(`${mpp1AfterMpp2.start}T00:00:00Z`) - Date.parse(`${mpp2.end}T00:00:00Z`)) / 86400000;
    assert.ok(gapDays >= 1874, `MPP1 após MPP2 deve esperar novo ciclo completo (45.000 h = 1875 dias), obtido ${gapDays}`);
  }

  // Próxima MPP0 após MPP2 deve ocorrer ~913 dias após o término da MPP2
  const mpp0AfterMpp2 = events.find((e) => e.tipo === 'MPP0' && e.start > mpp2.end);
  assert.ok(mpp0AfterMpp2, 'Deve agendar MPP0 ~2,5 anos após MPP2');
  const gapMpp0 = Math.round((Date.parse(`${mpp0AfterMpp2.start}T00:00:00Z`) - Date.parse(`${mpp2.end}T00:00:00Z`)) / 86400000);
  assert.equal(gapMpp0, 913);
});

test('Personalização por usina sobrescreve intervalos e durações sem ativar fator na MPP0', () => {
  const unit = {
    plantId: 12,
    plantName: 'Taquaruçu',
    unitId: 99,
    unitName: 'UG-01',
    ultimaManutencao: '2025-01-01',
    mpp2Termino: '2025-01-01',
    fatorUtilizacao: 0.5
  };

  const events = calculateUnitMppSchedule(unit, {
    windowStart: '2026-01-01',
    windowEnd: '2035-12-31',
    tipos: ['MPP0', 'MPP1', 'MPP2'],
    uheConfig: {
      mpp0IntervaloH: 17520, // 2 anos
      mpp0DuracaoDias: 4,
      mpp1IntervaloH: 25000,
      mpp1DuracaoDias: 12,
      mpp2IntervaloH: 50000,
      mpp2DuracaoDias: 50
    }
  });

  const firstMpp0 = events.find((e) => e.tipo === 'MPP0');
  const firstMpp1 = events.find((e) => e.tipo === 'MPP1');
  assert.equal(firstMpp0.duracaoDias, 4);
  assert.equal(firstMpp0.start, '2027-01-01'); // 17520 / 24 = 730 dias fixos (ignora fator 0.5)
  assert.equal(firstMpp1.duracaoDias, 12);
  // 25000 / 0.5 = 50000 h = 2083 dias após 2025-01-01 -> 2030-09-15
  assert.equal(firstMpp1.horasCalendario, 50000);
  assert.equal(firstMpp1.fatorUtilizacao, 0.5);
});

test('Filtro de tipos retorna apenas os tipos escolhidos respeitando hierarquia', () => {
  const unit = {
    plantId: 1,
    plantName: 'Jupiá',
    unitId: 41,
    unitName: 'UG-01',
    ultimaManutencao: '2024-06-01',
    mpp2Termino: '2024-06-01',
    fatorUtilizacao: 1.0
  };
  const onlyMpp1 = calculateUnitMppSchedule(unit, {
    windowStart: '2026-01-01',
    windowEnd: '2035-12-31',
    tipos: ['MPP1']
  });
  assert.ok(onlyMpp1.length >= 1);
  assert.ok(onlyMpp1.every((e) => e.tipo === 'MPP1'));
});

test('resolveEffectiveFactor usa 1.0 por padrão e respeita modo AUTO e PI (com fallback seguro)', () => {
  assert.equal(resolveEffectiveFactor({}), 1);
  assert.equal(resolveEffectiveFactor({ fatorUtilizacao: 0.75, modoCalculo: 'MANUAL', fatorHorimetro: 0.6 }), 0.75);
  assert.equal(resolveEffectiveFactor({ fatorUtilizacao: 0.75, modoCalculo: 'AUTO', fatorHorimetro: 0.62 }), 0.62);

  const piReady = resolveEffectiveFactorMeta({
    fatorUtilizacao: 0.80,
    modoCalculo: 'PI',
    fatorHorimetro: 0.65,
    fatorPi: 0.7123,
    piTag: '\\\\PI\\JUR\\UG01\\FATOR'
  });
  assert.equal(piReady.factor, 0.7123);
  assert.equal(piReady.source, 'PI');
  assert.equal(piReady.piTag, '\\\\PI\\JUR\\UG01\\FATOR');

  const piPending = resolveEffectiveFactorMeta({
    fatorUtilizacao: 0.80,
    modoCalculo: 'PI',
    fatorHorimetro: 0.65,
    fatorPi: null
  });
  assert.equal(piPending.factor, 0.8);
  assert.equal(piPending.source, 'MANUAL_FALLBACK_PI');
});
