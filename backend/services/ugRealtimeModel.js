'use strict';
const BUCKETS = ['operacao', 'parada', 'indefinido', 'invalidos', 'sem_monitoramento'];
function referenceDate(unit, asOfIso = null) {
  const dates = [unit.mpp2Termino, unit.modTermino].filter(Boolean).sort();
  if (!dates.length) return null;
  if (asOfIso) {
    const pastOrCurrent = dates.filter(date => date <= asOfIso);
    if (pastOrCurrent.length) return pastOrCurrent.at(-1);
  }
  return dates.at(-1) || null;
}
function matchUnit(unit, readings) {
  if (unit.piTag) return readings.find(row => row.tag === unit.piTag) || null;
  const number = Number(unit.numeroUg);
  if (!Number.isInteger(number) || number < 1) return null;
  const acronym = String(unit.plantAcronym || '').trim().toUpperCase();
  const matches = readings.filter(row => row.site === acronym && row.number === number);
  return matches.length === 1 ? matches[0] : null;
}
function counters(reading) {
  const values = BUCKETS.map(key => Number(reading?.seconds?.[key]));
  return values.every(value => Number.isFinite(value) && value >= 0)
    ? Object.fromEntries(BUCKETS.map((key, i) => [key, values[i]])) : null;
}
/** A base manual representa horas anteriores à coleta. Lacunas nunca contam como parada. */
function calculatePiFactor(unit, reading, snapshot) {
  const covered = Number(snapshot?.covered_until);
  const asOfIso = Number.isFinite(covered)
    ? new Date(covered * 1000).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const reference = referenceDate(unit, asOfIso);
  const seconds = counters(reading);
  const baseHor = Number(unit.horimetroAtual);
  const currentHorimeter = Number.isFinite(baseHor) ? baseHor : null;
  const factor = unit.modoCalculo === 'PI' ? (unit.fatorPi ?? unit.fatorUtilizacao)
    : (unit.fatorEfetivo ?? unit.fatorUtilizacao);
  const referenceSeconds = reference ? Date.parse(reference + 'T00:00:00Z') / 1000 : NaN;
  const confirmed = unit.modoCalculo === 'PI' && unit.piUpdatedAt
    ? Date.parse(unit.piUpdatedAt) / 1000 : (snapshot?.covered_until != null ? covered : Date.now() / 1000);
  const total = Number.isFinite(referenceSeconds) && confirmed >= referenceSeconds ? (confirmed - referenceSeconds) / 3600 : null;
  const fallback = { factor, baseline: unit.piBaseline || null,
    operatingHours: total == null ? null : total * factor, totalHours: total, horimeter: currentHorimeter, issue: null };
  if (unit.modoCalculo !== 'PI') return { ...fallback, factor: unit.fatorEfetivo ?? unit.fatorUtilizacao };
  if (!reference) return { ...fallback, issue: 'missing_reference' };
  if (!unit.hasConfiguredFactor) return { ...fallback, issue: 'missing_manual_factor' };
  if (!reading || !seconds || snapshot?.connection !== 'live' || !Number.isFinite(covered)) {
    return { ...fallback, issue: 'waiting_pi' };
  }
  if (!Number.isFinite(referenceSeconds) || covered <= referenceSeconds) return { ...fallback, issue: 'missing_reference' };
  let baseline = unit.piBaseline;
  if (!baseline && !['operacao', 'parada'].includes(reading.status)) return { ...fallback, issue: 'waiting_pi' };
  if (!baseline) {
    baseline = { version: 1, reference, tag: reading.tag, started: snapshot.started,
      covered, seconds, operatingHours: unit.fatorUtilizacao * (covered - referenceSeconds) / 3600,
      baseHorimeter: currentHorimeter };
  }
  if (baseline.invalid || baseline.version !== 1 || !baseline.seconds
    || !Number.isFinite(baseline.covered) || !Number.isFinite(baseline.operatingHours)
    || baseline.operatingHours < 0) return { ...fallback, issue: 'counter_reset' };
  if (baseline.reference !== reference) return { ...fallback, issue: 'reference_changed' };
  if (baseline.tag !== reading.tag || baseline.started !== snapshot.started || covered < baseline.covered) {
    return { ...fallback, issue: 'counter_reset' };
  }
  const delta = Object.fromEntries(BUCKETS.map(key => [key, seconds[key] - baseline.seconds[key]]));
  if (Object.values(delta).some(value => !Number.isFinite(value) || value < -0.01)) return { ...fallback, issue: 'counter_reset' };
  const gapSeconds = Math.max(0, (delta.indefinido || 0) + (delta.invalidos || 0) + (delta.sem_monitoramento || 0));
  const opDeltaHours = Math.max(0, delta.operacao) / 3600;
  const validDeltaHours = Math.max(0, delta.operacao + delta.parada) / 3600;
  const baseTotalHours = Math.max(0, (baseline.covered - referenceSeconds) / 3600);
  const totalHours = baseTotalHours + validDeltaHours;
  const operatingHours = baseline.operatingHours + opDeltaHours;
  const rawFactor = totalHours > 0 ? operatingHours / totalHours : factor;
  if (!Number.isFinite(rawFactor) || rawFactor < 0 || rawFactor > 1.000001) return { ...fallback, issue: 'invalid_factor' };
  const safeFactor = Math.max(0.0001, Math.min(1, rawFactor));
  const nextHorimeter = baseline.baseHorimeter != null && Number.isFinite(Number(baseline.baseHorimeter))
    ? Number((Number(baseline.baseHorimeter) + opDeltaHours).toFixed(2))
    : currentHorimeter;
  return { factor: safeFactor, baseline, operatingHours, totalHours, horimeter: nextHorimeter, gapSeconds, issue: null };
}
module.exports = { referenceDate, matchUnit, calculatePiFactor, counters };
