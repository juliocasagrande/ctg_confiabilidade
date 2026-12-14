// Valores percentuais da tabela de referência por UHE (TEIFa, TEIP).
const RATE_REFERENCES = new Map([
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

export function buildPlantRateReferenceSeries(plantName, monthCount, colors) {
  const key = String(plantName ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toUpperCase()
    .replace(/^UHE\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/^CANOAS 0([12])$/, 'CANOAS $1')
    .replace(/^CANOAS (I{1,2})$/, (_, roman) => `CANOAS ${roman.length}`);
  const rates = RATE_REFERENCES.get(key);
  if (!rates) return [];

  return rates.map((rate, index) => ({
    name: index === 0 ? 'TEIFa de referência' : 'TEIP de referência',
    type: 'line',
    data: Array(monthCount).fill(rate),
    symbol: 'none',
    lineStyle: { width: 1.7, type: 'dotted', color: colors[index] },
    itemStyle: { color: colors[index] },
    z: 5
  }));
}
