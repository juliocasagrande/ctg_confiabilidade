const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const { CLASSIFICADORES_ONS } = require('../backend/services/onsMaintenanceEngine');

async function loadHelper() {
  const fileUrl = pathToFileURL(path.resolve(__dirname, '../public/js/planning-ons.mjs')).href;
  return import(fileUrl);
}

test('defaultClassificationForTypeCode maps maintenance types according to ONS RO-AO.BR.04', async () => {
  const { defaultClassificationForTypeCode } = await loadHelper();

  assert.equal(defaultClassificationForTypeCode('BS'), 'GIS');
  assert.equal(defaultClassificationForTypeCode('MOD'), 'GIM');
  assert.equal(defaultClassificationForTypeCode('MPP0'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('MPP1'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('MPP2'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('MPAIE'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('C. PROG'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('CORR'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('CSEG'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('PRED'), 'GUM');
  assert.equal(defaultClassificationForTypeCode('HDF'), 'GUM');
  assert.equal(defaultClassificationForTypeCode(''), 'GUM');
});

test('computeDefaultExpurgoHours respects integral expurgo, franchise caps and taxed classifiers', async () => {
  const { computeDefaultExpurgoHours } = await loadHelper();
  const uheCatalog = CLASSIFICADORES_ONS.filter((c) => c.aplica_uhe);

  // Expurgo integral (7.1.3.2 / 7.1.3.3): 100% do período
  assert.equal(computeDefaultExpurgoHours('GIS', 48, uheCatalog), 48);
  assert.equal(computeDefaultExpurgoHours('GMP', 48, uheCatalog), 48); // alias legado de GIS
  assert.equal(computeDefaultExpurgoHours('GRE', 120, uheCatalog), 120);
  assert.equal(computeDefaultExpurgoHours('GHN', 72, uheCatalog), 72);
  assert.equal(computeDefaultExpurgoHours('GRB', 24, uheCatalog), 24);

  // Expurgo com franquia (7.1.3.2): limitado ao teto da franquia ONS
  assert.equal(computeDefaultExpurgoHours('GIM', 5000, uheCatalog), 5000);
  assert.equal(computeDefaultExpurgoHours('GIM', 10055.98, uheCatalog), 8760);
  assert.equal(computeDefaultExpurgoHours('GMT', 500, uheCatalog), 360);
  assert.equal(computeDefaultExpurgoHours('GIC', 1200, uheCatalog), 960);

  // Consideradas nas taxas (7.1.3.1): não expurga por padrão
  assert.equal(computeDefaultExpurgoHours('GUM', 240, uheCatalog), 0);
  assert.equal(computeDefaultExpurgoHours('GAC', 240, uheCatalog), 0);
  assert.equal(computeDefaultExpurgoHours('GRH', 240, uheCatalog), 0);

  // Período zero ou inválido
  assert.equal(computeDefaultExpurgoHours('GIS', 0, uheCatalog), 0);
  assert.equal(computeDefaultExpurgoHours('GIM', -10, uheCatalog), 0);
});

test('classificationBadgeInfo returns semantic tones and fallback stays synced with backend catalog', async () => {
  const { FALLBACK_ONS_CLASSIFICATIONS, classificationBadgeInfo } = await loadHelper();
  const backendUheCodes = CLASSIFICADORES_ONS.filter((c) => c.aplica_uhe).map((c) => c.codigo);
  const fallbackCodes = FALLBACK_ONS_CLASSIFICATIONS.map((c) => c.codigo);

  assert.deepEqual(fallbackCodes, backendUheCodes);
  assert.deepEqual(classificationBadgeInfo('GIS'), { label: 'GIS · Expurgo', tone: 'expurgo' });
  assert.deepEqual(classificationBadgeInfo('GIM'), { label: 'GIM · Franquia', tone: 'franquia' });
  assert.deepEqual(classificationBadgeInfo('GUM'), { label: 'GUM · Taxas', tone: 'taxa' });
});
