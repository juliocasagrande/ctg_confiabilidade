// Valores percentuais das tabelas de referência por UHE ([TEIFa, TEIP]).
// Vigência Jan/2018 a Dez/2022:
const RATE_REFERENCES_2018_2022 = new Map([
  ['ILHA SOLTEIRA', [2.533, 8.091]],
  ['JUPIA', [2.533, 8.091]],
  ['SALTO', [1.982, 5.292]],
  ['GARIBALDI', [1.638, 6.141]],
  ['JURUMIRIM', [1.982, 5.292]],
  ['CHAVANTES', [1.638, 6.141]],
  ['SALTO GRANDE', [2.068, 4.660]],
  ['CANOAS 2', [2.068, 4.660]],
  ['CANOAS 1', [2.068, 4.660]],
  ['CAPIVARA', [1.638, 6.141]],
  ['TAQUARUCU', [1.638, 6.141]],
  ['ROSANA', [1.638, 6.141]]
]);

// Vigência Jan/2023 em diante (Portaria MME 709/2022):
const RATE_REFERENCES_2023_ONWARD = new Map([
  ['JURUMIRIM', [1.844, 3.641]],
  ['CANOAS 1', [1.684, 3.796]],
  ['CANOAS 2', [1.684, 3.796]],
  ['CAPIVARA', [1.591, 3.707]],
  ['CHAVANTES', [1.591, 3.707]],
  ['GARIBALDI', [1.591, 3.707]],
  ['ILHA SOLTEIRA', [1.591, 3.707]],
  ['JUPIA', [3.190, 5.923]],
  ['ROSANA', [1.591, 3.707]],
  ['SALTO', [1.844, 3.641]],
  ['SALTO GRANDE', [1.684, 3.796]],
  ['TAQUARUCU', [1.591, 3.707]]
]);

const PLANT_ACRONYM_TO_KEY = new Map([
  ['ILS', 'ILHA SOLTEIRA'],
  ['JUP', 'JUPIA'],
  ['STO', 'SALTO'],
  ['GAR', 'GARIBALDI'],
  ['JUR', 'JURUMIRIM'],
  ['CHV', 'CHAVANTES'],
  ['SAG', 'SALTO GRANDE'],
  ['CN1', 'CANOAS 1'],
  ['CN2', 'CANOAS 2'],
  ['CPV', 'CAPIVARA'],
  ['TAQ', 'TAQUARUCU'],
  ['ROS', 'ROSANA']
]);

export const REF_PERIOD_2018_START = '2018-01';
export const REF_PERIOD_2023_START = '2023-01';

function normalizePlantReferenceKey(plantName) {
  const cleaned = String(plantName ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toUpperCase()
    .replace(/^UHE\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/^CANOAS 0([12])$/, 'CANOAS $1')
    .replace(/^CANOAS (I{1,2})$/, (_, roman) => `CANOAS ${roman.length}`);
  return PLANT_ACRONYM_TO_KEY.get(cleaned) || cleaned;
}

/**
 * Retorna { teifa, teip, idRef } de referência para uma UHE em uma competência 'YYYY-MM'.
 * - Até Dez/2022: tabela histórica de referência (estendida para competências anteriores a 2018).
 * - Jan/2023 em diante (ou sem mês informado): tabela vigente na aplicação.
 */
export function getPlantReferenceForMonth(plantName, monthYm = null) {
  const key = normalizePlantReferenceKey(plantName);
  let table = RATE_REFERENCES_2023_ONWARD;
  if (monthYm !== null && monthYm !== undefined && monthYm !== '') {
    const ym = String(monthYm).slice(0, 7);
    if (ym < REF_PERIOD_2023_START) table = RATE_REFERENCES_2018_2022;
  }
  const rates = table.get(key);
  if (!rates) return null;
  const [teifa, teip] = rates;
  return {
    teifa,
    teip,
    idRef: (1 - teifa / 100) * (1 - teip / 100)
  };
}

export function buildPlantRateReferenceSeries(plantName, timelineOrCount, colors) {
  if (Array.isArray(timelineOrCount)) {
    const refs = timelineOrCount.map((ym) => getPlantReferenceForMonth(plantName, ym));
    if (!refs.some(Boolean)) return [];
    const fields = [
      { key: 'teifa', name: 'TEIFa de referência' },
      { key: 'teip', name: 'TEIP de referência' }
    ];
    return fields.map(({ key, name }, index) => ({
      name,
      type: 'line',
      step: 'end',
      data: refs.map((ref) => (ref ? ref[key] : null)),
      symbol: 'none',
      lineStyle: { width: 1.7, type: 'dotted', color: colors[index] },
      itemStyle: { color: colors[index] },
      z: 5
    }));
  }

  const ref = getPlantReferenceForMonth(plantName, null);
  if (!ref) return [];
  return [ref.teifa, ref.teip].map((rate, index) => ({
    name: index === 0 ? 'TEIFa de referência' : 'TEIP de referência',
    type: 'line',
    data: Array(timelineOrCount).fill(rate),
    symbol: 'none',
    lineStyle: { width: 1.7, type: 'dotted', color: colors[index] },
    itemStyle: { color: colors[index] },
    z: 5
  }));
}

export function buildPlantIdReferenceSeries(plantName, timelineOrCount, color, { name = 'ID de referência' } = {}) {
  if (Array.isArray(timelineOrCount)) {
    const data = timelineOrCount.map((ym) => getPlantReferenceForMonth(plantName, ym)?.idRef ?? null);
    if (!data.some(Number.isFinite)) return [];
    return [{
      name,
      type: 'line',
      step: 'end',
      data,
      symbol: 'none',
      lineStyle: { width: 1.8, type: 'dashed', color },
      itemStyle: { color },
      z: 5
    }];
  }

  const ref = getPlantReferenceForMonth(plantName, null);
  if (!ref) return [];
  return [{
    name,
    type: 'line',
    data: Array(timelineOrCount).fill(ref.idRef),
    symbol: 'none',
    lineStyle: { width: 1.8, type: 'dashed', color },
    itemStyle: { color },
    z: 5
  }];
}
