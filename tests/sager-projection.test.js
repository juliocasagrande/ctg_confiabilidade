const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateCutoff } = require('../backend/services/sagerTimelineService');
const { classifyObservedIntervals } = require('../backend/services/sagerClassificationService');
const { projectUnitFuture } = require('../backend/services/sagerProjectionService');

test('Exemplo controlado UG05 ILS (corte 23/12/2026 00:00): baselines e Modelo 3 conservam 744h', () => {
  const bounds = validateCutoff('2026-12', '2026-12-23T00:00:00-03:00');
  assert.equal(bounds.observedHours, 528);
  assert.equal(bounds.forecastHours, 216);

  // Constrói histórico observado sintético com exatamente 236.6667h LIG, 267.8333h DCO e 23.5h DUR = 528h
  const hMs = 3600000;
  const t0 = bounds.monthStartMs;
  const durHours = 23.5;
  const ligHours = 236.6667;
  const dcoHours = 528 - durHours - ligHours; // 267.8333

  const rawIntervals = [
    { startMs: t0, endMs: t0 + durHours * hMs, durationHours: durHours, state: 'DUR', condition: '', origin: 'GUM', availableMW: 0 },
    { startMs: t0 + durHours * hMs, endMs: t0 + (durHours + dcoHours) * hMs, durationHours: dcoHours, state: 'DCO', condition: 'NOR', origin: '', availableMW: 170 },
    { startMs: t0 + (durHours + dcoHours) * hMs, endMs: bounds.cutoffMs, durationHours: ligHours, state: 'LIG', condition: 'NOR', origin: '', availableMW: 170 }
  ];
  const classified = classifyObservedIntervals(rawIntervals, 170);
  assert.equal(classified.conservation.valid, true);

  const prop = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 170,
    method: 'proportional'
  });
  assert.equal(prop.conservation.valid, true);
  assert.equal(prop.total.HP, 744);
  assert.ok(Math.abs(prop.projected.HS - 101.328) < 0.05, `esperado ~101.328, obtido ${prop.projected.HS}`);
  assert.ok(Math.abs(prop.projected.HRD - 114.672) < 0.05, `esperado ~114.672, obtido ${prop.projected.HRD}`);

  const pers = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 170,
    method: 'persistence'
  });
  assert.equal(pers.conservation.valid, true);
  assert.equal(pers.projected.HS, 216);
  assert.equal(pers.projected.HRD, 0);

  const adaptive = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 170,
    method: 'adaptive'
  });
  assert.equal(adaptive.conservation.valid, true);
  assert.equal(adaptive.total.HP, 744);
  assert.equal(adaptive.observed.HDP, 23.5);
  assert.ok(adaptive.projected.HS >= 0 && adaptive.projected.HRD >= 0);
  assert.ok(Math.abs((adaptive.projected.HS + adaptive.projected.HRD) - 216) < 1e-4);
});

test('Indisponibilidade ativa no corte sem retorno planejado persiste conservadoramente; com retorno planejado retoma despacho', () => {
  const bounds = validateCutoff('2026-12', '2026-12-20T00:00:00-03:00');
  const hMs = 3600000;
  const rawIntervals = [
    { startMs: bounds.monthStartMs, endMs: bounds.monthStartMs + 400 * hMs, durationHours: 400, state: 'LIG', condition: 'NOR', origin: '', availableMW: 100 },
    { startMs: bounds.monthStartMs + 400 * hMs, endMs: bounds.cutoffMs, durationHours: 56, state: 'DAU', condition: '', origin: 'GUM', availableMW: 0 }
  ];
  const classified = classifyObservedIntervals(rawIntervals, 100);

  // Sem previsão de retorno -> persiste HDF até o fim do mês e emite alerta
  const noReturn = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 100,
    plannedEvents: [],
    method: 'adaptive'
  });
  assert.equal(noReturn.conservation.valid, true);
  assert.equal(noReturn.projected.HDF, bounds.forecastHours);
  assert.equal(noReturn.projected.HS, 0);
  assert.ok(noReturn.warnings.some((w) => w.code === 'ACTIVE_OUTAGE_NO_KNOWN_RETURN'));

  // Com retorno planejado em 48h após o corte -> 48h HDF + restante projetado como disponível (100% ligada no histórico)
  const withReturn = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 100,
    plannedEvents: [{
      startMs: bounds.cutoffMs - 10 * hMs,
      endMs: bounds.cutoffMs + 48 * hMs,
      parameter: 'HDF'
    }],
    method: 'adaptive'
  });
  assert.equal(withReturn.conservation.valid, true);
  assert.equal(withReturn.projected.HDF, 48);
  assert.equal(withReturn.projected.HS, bounds.forecastHours - 48);
});

test('Manutenção futura planejada prevalece sobre perfil estatístico sem dupla contagem', () => {
  const bounds = validateCutoff('2026-12', '2026-12-20T00:00:00-03:00');
  const hMs = 3600000;
  const classified = classifyObservedIntervals([
    { startMs: bounds.monthStartMs, endMs: bounds.cutoffMs, durationHours: bounds.observedHours, state: 'LIG', condition: 'NOR', origin: '', availableMW: 100 }
  ], 100);

  // Duas manutenções futuras sobrepostas (dia 22..25 e dia 24..26 => união = 4 dias = 96h)
  const planned = [
    { startMs: bounds.cutoffMs + 48 * hMs, endMs: bounds.cutoffMs + 120 * hMs, parameter: 'HDP' },
    { startMs: bounds.cutoffMs + 96 * hMs, endMs: bounds.cutoffMs + 144 * hMs, parameter: 'HDP' }
  ];

  const proj = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 100,
    plannedEvents: planned,
    method: 'adaptive'
  });
  assert.equal(proj.conservation.valid, true);
  assert.equal(proj.projected.HDP, 96);
  assert.equal(proj.projected.HS, bounds.forecastHours - 96);
  assert.equal(proj.total.HP, 744);
});

test('Fallback determinístico com pouca exposição não gera NaN/divisão por zero e preserva conservação', () => {
  const bounds = validateCutoff('2026-12', '2026-12-01T02:00:00-03:00'); // apenas 2h observadas
  const classified = classifyObservedIntervals([
    { startMs: bounds.monthStartMs, endMs: bounds.cutoffMs, durationHours: 2, state: 'DCO', condition: 'NOR', origin: '', availableMW: 100 }
  ], 100);

  const proj = projectUnitFuture({
    classifiedIntervals: classified.classifiedIntervals,
    observedHours: classified.hours,
    bounds,
    nominalMW: 100,
    method: 'adaptive'
  });
  assert.equal(proj.conservation.valid, true);
  assert.equal(proj.profileQuality.fallback, true);
  assert.equal(proj.profileQuality.confidence, 'low');
  assert.equal(proj.projected.HRD, 742);
  assert.equal(proj.projected.HS, 0);
  assert.ok(proj.warnings.some((w) => w.code === 'LOW_DISPATCHABLE_SUPPORT'));
});
