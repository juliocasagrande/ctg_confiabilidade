const assert = require('node:assert/strict');
const test = require('node:test');

test('exporta o cenário determinístico em UTF-8 com data local, séries e valores indisponíveis nulos', async () => {
  const { buildFidScenarioExport } = await import('../public/js/fid-scenario-export.mjs');
  const lastRes = { mes: '2027-01', id_verificado: 0.972314, fid_bruto: 1.026061, fid_mra: 1, teifa: NaN, teip: 0.0191 };
  const file = buildFidScenarioExport({
    data: {
      mes_base: '2026-12', conciliacao_resumo: { ok: 22, total: 24 },
      ugs: [{ cod_ceg: 'UHE.1', potencia_mw: 100 }, { cod_ceg: 'UHE.1', potencia_mw: 120 }],
      configs: { ILHA_SOLTEIRA: { aplica_aji: true, mes_corte_aji: 12 } }
    },
    name: 'Cenário 1',
    projection: {
      usina: { usina: 'UHE Ilha Solteira', cod_ceg: 'UHE.1' }, idRef: 0.94761,
      simProj: { resultados: [lastRes], plano: [{ HDP: 3, HEDP: 2, HDF: 4, HEDF: 3, HRD: 1, HDCE: 2 }] },
      planProj: { resultados: [{ mes: lastRes.mes, fid_bruto: 1.01, teip: 0.0192 }] },
      lastRes, minFidRes: lastRes, riskMonths: 0, margem: null
    },
    flow: [{ mes: lastRes.mes, entrandoNeg: -7, saindoTotal: 8, saldoAcumulado: Infinity }],
    results: {},
    now: new Date('2026-12-11T17:30:00Z')
  });
  assert.equal(file.filename, 'ILHA_SOLTEIRA_CENARIO_1_20261211_1430.json');
  assert.match(file.json, /^\{\n  "schema_version": "1.0",/);
  const { exported_at, metadados, deterministico, estocastico, milp } = JSON.parse(file.json);
  assert.equal(exported_at, '2026-12-11T14:30:00-03:00');
  assert.equal(metadados.conciliacao_ons, '22/24 OK');
  assert.equal(metadados.ug_media_mw, 110);
  assert.equal(metadados.premissas.aplica_aji, false);
  assert.equal(deterministico.kpis.id_final, 0.97231);
  assert.equal(deterministico.kpis.expurgo_total_h, 3);
  assert.deepEqual(deterministico.series_mensais[0], {
    mes: '2027-01', id: 0.97231, fid_bruto: 1.02606, fid_bruto_plano: 1.01, fid_mra: 1,
    teip: 0.0191, teip_plano: 0.0192, teifa: null, entrando_h_ug: -7, saindo_h_ug: 8, saldo_fid1_h_ug: null
  });
  assert.equal(estocastico, null);
  assert.equal(milp, null);
});

test('procura o pior mês em toda a trajetória usando a referência vigente em cada mês', async () => {
  const { summarizeStochasticExport } = await import('../public/js/fid-scenario-export.mjs');
  const projecao = [
    { mes: '2030-01', p50: 0.95, idr: 0.96, cvar95: 0.88, prob_violacao: 0.65 },
    { mes: '2030-02', p50: 0.94, idr: 0.93, cvar95: 0.89, prob_violacao: 0.70 },
    { mes: '2030-03', p50: 0.97, idr: 0.95, cvar95: 0.95, prob_violacao: 0.02, det: 0.98 }
  ];
  const strategy = { name: 'Caso-Base', hedfReduction: 0, hdpSlip: 1, severeReduction: 0 };
  const { data } = summarizeStochasticExport({
    activeIndex: 0, trajetorias: 10000, historico_anual_forcadas: [], posteriores_bayes: [],
    analyses: [{ nome: strategy.name, projecao, drivers_variancia: [], financeiro: { elegivel_aji: false, aji: {} } }]
  }, {}, strategy);
  assert.equal(data.kpis_finais.mes, '2030-03');
  assert.deepEqual(data.pior_janela_horizonte, {
    mes_min_p50: '2030-02', min_p50: 0.94, min_cvar95: 0.88, max_prob_violacao_idr: 0.7, meses_p50_abaixo_idr: 1
  });
});
