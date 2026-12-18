const assert = require('node:assert/strict');
const { describe, test, before } = require('node:test');
const ExcelJS = require('exceljs');
const { computeOnsDatasetFromParquets, readStochasticOnsHours } = require('../backend/services/onsSyncService');
const configs = require('../backend/config/plants_stochastic_config.json');

const model = import('../public/js/fid-stochastic-input.mjs');
const engine = import('../public/js/fid-stochastic-engine.mjs');
const catalogPath = process.env.FID_JUPIA_CATALOG;
const jupiaCeg = 'UHE.PH.SP.001282-3.01';

test('o motor aplica parâmetros individuais de UGs e GSUs sem mudar a ponderação regulatória por potência', async () => {
  const [{ plantAssumptions, prepareStochasticInput }, { runStochasticSuite }] = await Promise.all([model, engine]);
  const plant = { cod_ceg: 'UHE.FROTA', usina: 'Usina de teste' };
  const data = {
    horas: [1, 2].map((ug) => ({ cod_ceg: plant.cod_ceg, ug, data: '2026-11-01', HP: 720 })),
    ugs: [1, 2].map((ug) => ({ cod_ceg: plant.cod_ceg, ug, potencia_mw: 100 }))
  };
  const input = prepareStochasticInput({ data, plant, catalog: [] });
  const base = { ...plantAssumptions(plant), mod_ugs: [2] };
  const config = {
    ...base,
    confiabilidade_ugs: {
      2: { original: { rho: 0.95 }, modernizada: { rho: 1.1, lambda: 100, mttr_h: 70 } }
    },
    confiabilidade_gsus: { 2: { lambda: 0, mttr_h: 300 } }
  };
  const options = { n: 32, seed: 42 };
  const reference = runStochasticSuite(input, base, undefined, options);
  const configured = runStochasticSuite(input, config, undefined, options);
  assert.equal(reference.potencia_equivalente_mw[0].potencia_mw, 200);
  assert.equal(configured.potencia_equivalente_mw[0].potencia_mw, 210);
  assert.equal(configured.janela_historica.at(-1).hp, reference.janela_historica.at(-1).hp);
  assert.ok(configured.analyses[0].projecao[0].p50 < reference.analyses[0].projecao[0].p50);
  assert.throws(() => runStochasticSuite(input, {
    ...config, confiabilidade_gsus: { 2: { lambda: -1 } }
  }, undefined, options), /GSU 2: lambda/);
});

function near(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `observado ${actual}, esperado ${expected} ± ${tolerance}`);
}

async function readJupiaCatalog(filename) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filename);
  const sheet = workbook.getWorksheet('Jupia');
  assert.equal(sheet.getCell('C8').value, 'Tipo');
  assert.equal(sheet.getCell('M8').value, 'HRD (h)');
  const catalog = [];
  sheet.eachRow((row, index) => {
    if (index <= 8) return;
    const [, plant, unit, tipo, , start, end, , , hdp, hdf, hedp, , hrd] = row.values;
    if (String(plant).toUpperCase() !== 'JUPIA' || !(start instanceof Date) || !(end instanceof Date)) return;
    catalog.push({
      ug: Number(String(unit).match(/\d+/)?.[0]), tipo,
      inicio: start.toISOString().slice(0, 10), termino: end.toISOString().slice(0, 10),
      hdp, hdf, hedp, hrd
    });
  });
  assert.ok(catalog.length > 0, 'Catálogo de Jupiá vazio');
  return catalog;
}

describe('Seção 7 — UHE Jupiá, N=10.000, seed=42', {
  skip: !catalogPath && 'Informe FID_JUPIA_CATALOG com o caminho do catálogo Excel de Jupiá'
}, () => {
  let suite;
  let base;
  let actionB;
  let december;

  before(async () => {
    const [{ plantAssumptions, prepareStochasticInput }, { runStochasticSuite }, data, horas, catalog] =
      await Promise.all([model, engine, computeOnsDatasetFromParquets(), readStochasticOnsHours(), readJupiaCatalog(catalogPath)]);
    const plant = data.usinas.find(({ cod_ceg }) => cod_ceg === jupiaCeg);
    assert.ok(plant, 'UHE Jupiá não encontrada nos Parquets');
    const config = plantAssumptions({ ...plant, usina: ' UHE Jupiá ' }, configs);
    assert.equal(config.isDefault, false);
    const input = prepareStochasticInput({ data: { ...data, horas }, plant, catalog });
    const started = performance.now();
    suite = runStochasticSuite(input, config, undefined, { n: 10000, seed: 42 });
    [base, , actionB] = suite.analyses;
    december = base.projecao.find(({ mes }) => mes === '2028-12');
    console.info(JSON.stringify({
      runtimeMs: Math.round(performance.now() - started),
      idr: suite.idr,
      historicoNov2026: suite.historico_mensal.at(-1),
      ug09: suite.conciliacoes.find(({ ug }) => ug === 9),
      dezembro2028: december,
      drivers: base.drivers_variancia,
      aji: Object.fromEntries(Object.entries(base.financeiro.aji).map(([key, cycle]) => [key, cycle.fator_medio_pct])),
      acaoB: actionB.projecao.find(({ mes }) => mes === '2028-12')
    }));
  });

  test('IDr de 91,08%', () => near(suite.idr, 0.910759, 0.0001));

  test('IDv, TEIP e TEIFa ONS de novembro de 2026', () => {
    const history = suite.historico_mensal.find(({ mes }) => mes === '2026-11');
    near(history.idv, 0.9299, 0.0002);
    near(history.teip, 0.0471, 0.0002);
    near(history.teifa, 0.0242, 0.0002);
  });

  test('conciliação da modernização da UG-09', () => {
    const event = suite.conciliacoes.find(({ ug, ongoing }) => ug === 9 && ongoing);
    near(event.allocatedHdp, 2904, 24);
    assert.equal(event.allocatedHrd, 0);
    assert.equal(event.termino, '2027-03-31');
  });

  test('IDv determinístico em dezembro de 2028', () => near(december.det, 0.9188, 0.0005));
  test('P50 do Caso-Base em dezembro de 2028', () => near(december.p50, 0.9207, 0.0015));

  test('risco de violação do Caso-Base em dezembro de 2028', () => {
    assert.ok(december.prob_violacao >= 0.015 && december.prob_violacao <= 0.045, `observado ${december.prob_violacao}`);
  });

  test('HEDF sazonal é o maior driver em dezembro de 2028', () => {
    const first = base.drivers_variancia[0];
    assert.equal(first.fator, 'HEDF Sazonal (Jan–Mai)');
    assert.ok(first.peso_pct > 40, `observado ${first.peso_pct}%`);
  });

  test('AjI médio dos ciclos com defasagem tarifária (dez/2027 -> 2028/29 e dez/2028 -> 2029/30)', () => {
    assert.ok(base.financeiro.aji['2028/29']);
    assert.ok(base.financeiro.aji['2029/30']);
    assert.ok(base.financeiro.aji['2028/29'].fator_medio_pct > 2.0);
    assert.ok(base.financeiro.aji['2029/30'].fator_medio_pct > 2.0);
  });

  test('ganho da Ação B e risco abaixo de 1% em dezembro de 2028', () => {
    const improved = actionB.projecao.find(({ mes }) => mes === '2028-12');
    assert.ok(improved.p50 > december.p50 + 0.0025, `ganho observado ${improved.p50 - december.p50}`);
    assert.ok(improved.prob_violacao < 0.01, `risco observado ${improved.prob_violacao}`);
  });
});

test('fallback de usina sem cadastro e sem catálogo', async () => {
  const [{ plantAssumptions, prepareStochasticInput }, { runStochasticSuite }] = await Promise.all([model, engine]);
  const plant = { cod_ceg: 'UHE.TESTE', usina: 'UHE Teste', teif_referencia: 0.024 };
  const data = {
    horas: [{ cod_ceg: plant.cod_ceg, ug: 1, data: '2026-11-01', HP: 720, HDP: 12 }],
    ugs: [{ cod_ceg: plant.cod_ceg, ug: 1, potencia_mw: 100 }]
  };
  const config = plantAssumptions(plant, configs);
  assert.equal(config.isDefault, true);
  assert.equal(config.teif_ref, 0.024);
  assert.equal(config.ip_ref, 0.05);
  assert.equal(config.aplica_aji, false);
  const input = prepareStochasticInput({ data, plant, catalog: [] });
  assert.equal(input.usesHistoricalHdp, true);
  assert.equal(input.units[0].schedule[11].heavy, 12);
  const suite = runStochasticSuite(input, config, undefined, { n: 64 });
  assert.equal(suite.analyses[0].projecao.length, 24);
  assert.equal(suite.analyses[0].financeiro.meta.elegivel_aji, false);
  assert.equal(Object.keys(suite.analyses[0].financeiro.aji).length, 0);
});
