const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const enginePromise = import('../public/js/fid-engine.mjs');
const planModelPromise = import('../public/js/fid-plan-model.mjs');
const flowTooltipPromise = import('../public/js/fid-flow-tooltip.mjs');

async function buildMultiPlantFixture() {
  const { moverMes, horasMes } = await enginePromise;
  const base = '2026-10';
  const plants = [
    { cod_ceg: 'UHE.CHV.001', plantId: 7, usina: 'Chavantes', sigla: 'CHV', polo: 'Polo Chavantes', faixa: 3, id_referencia: 0.9476097837, ugsCount: 4, pot: 103.5 },
    { cod_ceg: 'UHE.JUR.001', plantId: 18, usina: 'Jurumirim', sigla: 'JUR', polo: 'Polo Chavantes', faixa: 2, id_referencia: 0.9458214004, ugsCount: 2, pot: 50.48 },
    { cod_ceg: 'UHE.JUP.001', plantId: 1, usina: 'Jupia', sigla: 'JUP', polo: 'Polo Jupiá', faixa: 3, id_referencia: 0.910759437, ugsCount: 2, pot: 110.8 },
    { cod_ceg: 'UHE.ILS.001', plantId: 2, usina: 'Ilha Solteira', sigla: 'ILS', polo: 'Polo Ilha Solteira', faixa: 3, id_referencia: 0.9476097837, ugsCount: 2, pot: 176.0 },
    { cod_ceg: 'UHE.CPV.001', plantId: 11, usina: 'Capivara', sigla: 'CPV', polo: 'Polo Capivara', faixa: 3, id_referencia: 0.9476097837, ugsCount: 2, pot: 160.0 }
  ];

  const usinas = plants.map(({ ugsCount, pot, ...u }) => u);
  const ugs = [];
  const horas = [];
  const mensal = [];

  for (const p of plants) {
    for (let ug = 1; ug <= p.ugsCount; ug += 1) {
      ugs.push({
        cod_ceg: p.cod_ceg,
        plantId: p.plantId,
        unitId: p.plantId * 100 + ug,
        unitName: `UG-${String(ug).padStart(2, '0')}`,
        ug,
        potencia_mw: p.pot
      });
      horas.push({
        cod_ceg: p.cod_ceg,
        data: `${base}-01`,
        ug,
        potencia_ug_mw: p.pot,
        HDP: ug === 1 ? 12 : 0,
        HDF: ug === 1 ? 2 : 0,
        HEDP: 0,
        HEDF: 0,
        HRD: 0,
        HDCE: 0,
        HP: 744
      });
    }

    for (let i = 0; i < 60; i += 1) {
      const mes = moverMes(base, i - 59);
      const hp = horasMes(mes);
      const nfUnit = p.sigla === 'CHV' ? 0.017 : 2.5;
      mensal.push({
        cod_ceg: p.cod_ceg,
        mes,
        mes_valido: true,
        numerador_teifa: p.pot * p.ugsCount * nfUnit,
        denominador_teifa: p.pot * p.ugsCount * (hp - 5),
        numerador_teip: p.pot * p.ugsCount * 5,
        denominador_teip: p.pot * p.ugsCount * hp
      });
    }
  }

  return {
    mes_base: base,
    usinas,
    ugs,
    horas,
    mensal,
    projecao_faixas: [
      { faixa: 2, id_proj_2028_pct: 95.1 },
      { faixa: 3, id_proj_2028_pct: 95.4 }
    ],
    classificacoes_ons: [
      { codigo: 'GUM', nome: 'Gerador', aplica_uhe: true, expurgo_integral: false, destino_expurgo: '' },
      { codigo: 'GIS', nome: 'Determinação ONS', aplica_uhe: true, expurgo_integral: true, destino_expurgo: 'HRD' }
    ],
    tipos_manutencao: [
      { id: 1, code: 'MPP0', name: 'MPP0' },
      { id: 2, code: 'MPP1', name: 'MPP1' },
      { id: 3, code: 'MPP2', name: 'MPP2' }
    ],
    manutencoes_mensal: [
      {
        cod_ceg: 'UHE.CHV.001',
        mes: '2027-02',
        ug: 1,
        hdp_programado: 48,
        hrd_expurgado: 0,
        hdce_expurgado: 0,
        tem_mod: false,
        tem_mpp: true,
        tipos_manut: 'MPP0'
      },
      {
        cod_ceg: 'UHE.JUR.001',
        mes: '2027-05',
        ug: 2,
        hdp_programado: 96,
        hrd_expurgado: 24,
        hdce_expurgado: 0,
        tem_mod: false,
        tem_mpp: true,
        tipos_manut: 'MPP1'
      }
    ],
    manutencoes_eventos: []
  };
}

test('getPolosCatalog e normalizePoloName agrupam Jupiá, Ilha Solteira, Chavantes e Capivara', async () => {
  const { normalizePoloName, getPolosCatalog, getPlantsByPolo } = await planModelPromise;
  const dados = await buildMultiPlantFixture();

  assert.equal(normalizePoloName('Chavantes'), 'Polo Chavantes');
  assert.equal(normalizePoloName('Jupia'), 'Polo Jupiá');
  assert.equal(normalizePoloName('Polo Ilha Solteira'), 'Polo Ilha Solteira');
  assert.equal(normalizePoloName('capivara'), 'Polo Capivara');

  const catalog = getPolosCatalog(dados);
  assert.deepEqual(catalog.map((c) => c.polo), [
    'Polo Jupiá',
    'Polo Ilha Solteira',
    'Polo Chavantes',
    'Polo Capivara'
  ]);
  assert.equal(getPlantsByPolo(dados, 'Polo Chavantes').length, 2);
});

test('computeAnnualHdfReference aplica TEIFa * HP e piso mínimo de 48 horas em ano comum e bissexto', async () => {
  const { computeAnnualHdfReference, evaluatePlanPlant } = await planModelPromise;
  const dados = await buildMultiPlantFixture();

  // Chavantes (4 UGs) tem TEIFa muito baixa -> calculado < 48 -> ajustado = 48h
  const chv2027 = computeAnnualHdfReference(dados, 'UHE.CHV.001', 2027);
  assert.equal(chv2027.daysInYear, 365);
  assert.equal(chv2027.hpAno, 35040);
  assert.equal(chv2027.appliedFloor, true);
  assert.equal(chv2027.hdfAjustado, 48);

  // 2028 é bissexto -> 366 dias
  const jur2028 = computeAnnualHdfReference(dados, 'UHE.JUR.001', 2028);
  assert.equal(jur2028.daysInYear, 366);
  assert.equal(jur2028.hpAno, 366 * 24 * 2);
  assert.equal(jur2028.appliedFloor, false);
  assert.ok(jur2028.hdfAjustado > 48);

  // Avalia múltiplas UHEs com mistura de Plano Oficial (Chavantes) e Cenário Simulado (Jurumirim)
  const evalChv = evaluatePlanPlant(dados, {
    codCeg: 'UHE.CHV.001',
    year: 2027,
    chartEndYear: 2030,
    hdfMode: 'teifa_reserve'
  });
  assert.equal(evalChv.hdpTable.months[1], 48); // Fev/2027
  assert.equal(evalChv.hdpTable.total, 48);
  assert.ok(Math.abs(evalChv.hdfTable.total - 48) < 0.05, `Esperado ~48h HDF, obtido ${evalChv.hdfTable.total}`);
  assert.equal(evalChv.monthlyMetrics.length, 12);
  assert.ok(evalChv.decemberSeries.some((p) => p.label === 'Dez/30'));

  const evalJurSim = evaluatePlanPlant(dados, {
    codCeg: 'UHE.JUR.001',
    scenario: {
      id: 90,
      nome: 'Estresse Forçado JUR',
      cod_ceg: 'UHE.JUR.001',
      plantId: 18,
      horizonte_meses: 24,
      id_referencia: 0.9458214004,
      config: { incluirPlano: true, aplicarExpurgos: true },
      eventos: [{
        ug: '1',
        tipo_codigo: 'HDF',
        campo_impacto: 'HDF',
        inicio: '2027-08-01',
        termino: '2027-08-02',
        horas_brutas: 48,
        expurgo_horas: 0,
        classificacao: 'GUM',
        descricao: 'Parada forçada simulada'
      }]
    },
    year: 2027,
    chartEndYear: 2030,
    hdfMode: 'teifa_reserve'
  });

  assert.equal(evalJurSim.isOfficialBaseline, false);
  assert.equal(evalJurSim.hdpTable.months[4], 96); // Mai/2027
  // HDF explícito presente no cenário é preservado sem duplicar reserva
  assert.equal(evalJurSim.hdfTable.usedReserve, false);
  assert.equal(evalJurSim.hdfTable.months[7], 48);
  assert.equal(evalJurSim.hdfTable.total, 48);
});

test('Metas CTG projetam o plano oficial com acréscimos aplicados somente a HDP', async () => {
  const { evaluateAvailabilityTargets, evaluatePlanPlant } = await planModelPromise;
  const { construirEdicoesPlano, projetar } = await enginePromise;
  const dados = await buildMultiPlantFixture();
  const codCeg = 'UHE.CHV.001';
  Object.assign(dados.manutencoes_mensal[0], {
    hdf_forcado: 10, hedp_programado: 30, hrd_expurgado: 40
  });
  const options = { codCeg, year: 2027, chartEndYear: 2028, aplicarExpurgosOfficial: true };
  const metas = evaluateAvailabilityTargets(dados, options);
  const official = evaluatePlanPlant(dados, { ...options, hdfMode: 'explicit' });

  assert.deepEqual(metas.targets.map((target) => target.level), [120, 100, 80]);
  assert.deepEqual(metas.targets[0].monthly, official.monthlyMetrics.map((row) => row.id_verificado));
  const december = metas.decembers.indexOf('2027-12');
  assert.deepEqual(metas.targets.map((target) => Number(target.annualHours[december].toFixed(1))), [88, 136, 184]);
  for (const [index, hdp] of [[1, 96], [2, 144]]) {
    const editions = construirEdicoesPlano(dados, codCeg, 26);
    editions['2027-02|1'].HDP = hdp;
    const { resultados } = projetar(dados, codCeg, 26, editions);
    const expected = resultados.find((row) => row.mes === '2027-02').id_verificado;
    assert.ok(Math.abs(metas.targets[index].monthly[1] - expected) < 1e-12);
    assert.equal(metas.targets[index].annual[0], metas.targets[0].annual[0]);
    assert.equal(metas.targets[index].annual[metas.decembers.indexOf('2027-12')], metas.targets[index].monthly[11]);
  }
  assert.equal(dados.manutencoes_mensal[0].hdp_programado, 48);
});

test('Metas CTG respeitam horas por UG e consolidam as UHEs pela potência', async () => {
  const { evaluateAvailabilityTargets, consolidateAvailabilityTargets } = await planModelPromise;
  const dados = await buildMultiPlantFixture();
  Object.assign(dados.manutencoes_mensal[0], { hdp_programado: 622, hedp_programado: 44, hdf_forcado: 6 });
  const options = { year: 2027, chartEndYear: 2027, hdfMode: 'teifa_reserve' };
  const chv = evaluateAvailabilityTargets(dados, { ...options, codCeg: 'UHE.CHV.001' });
  const jur = evaluateAvailabilityTargets(dados, { ...options, codCeg: 'UHE.JUR.001' });
  const selection = consolidateAvailabilityTargets([chv, jur]);

  assert.ok(Number.isFinite(chv.targets[2].monthly[1]));
  const chvDec = chv.decembers.indexOf('2027-12');
  assert.ok(Math.abs(chv.targets[1].annualHours[chvDec] - chv.targets[0].annualHours[chvDec] - 62.2) < 1e-6);
  assert.ok(Math.abs(chv.targets[2].annualHours[chvDec] - chv.targets[0].annualHours[chvDec] - 124.4) < 1e-6);
  assert.ok(chv.targets[0].annual[chvDec] > chv.targets[1].annual[chvDec]);
  assert.ok(chv.targets[1].annual[chvDec] > chv.targets[2].annual[chvDec]);
  const expected = (chv.targets[1].monthly[1] * 414 + jur.targets[1].monthly[1] * 100.96) / 514.96;
  assert.ok(Math.abs(selection.targets[1].monthly[1] - expected) < 1e-12);
  const december = selection.decembers.indexOf('2027-12');
  for (const [index, target] of selection.targets.entries()) {
    assert.equal(target.annualHours[december], chv.targets[index].annualHours[december] + jur.targets[index].annualHours[december]);
  }
});

test('Piso anual de HDP cabe em outros meses e UGs quando a parada ocupa todo o mês', async () => {
  const { evaluateAvailabilityTargets } = await planModelPromise;
  const dados = await buildMultiPlantFixture();
  const codCeg = 'UHE.CHV.001';
  Object.assign(dados.manutencoes_mensal[0], {
    hdp_programado: 384, hdf_forcado: 48, hrd_expurgado: 240
  });
  const { targets, decembers } = evaluateAvailabilityTargets(dados, { codCeg, year: 2027 });
  const december = decembers.indexOf('2027-12');

  assert.deepEqual(targets.map((target) => target.annualHours[december]), [432, 480, 528]);
  assert.ok(targets[0].annual[december] > targets[1].annual[december]);
  assert.ok(targets[1].annual[december] > targets[2].annual[december]);
});

test('Tempo para FID = 1 reproduz janela histórica do snapshot ONS (Dez/2024) com precisão', async () => {
  const { evaluatePlanPlant } = await planModelPromise;
  const snapPath = path.resolve(__dirname, '../data/ons/ons_snapshot.json');
  if (!fs.existsSync(snapPath)) return;

  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  const jur = snap.usinas.find((u) => u.sigla === 'JUR');
  const chv = snap.usinas.find((u) => u.sigla === 'CHV');
  assert.ok(jur && chv);

  const evalJur2024 = evaluatePlanPlant(snap, {
    codCeg: jur.cod_ceg,
    year: 2024,
    chartEndYear: 2027,
    hdfMode: 'teifa_reserve'
  });
  const dez24Jur = evalJur2024.monthlyMetrics[11];
  assert.equal(dez24Jur.isHistorical, true);
  assert.ok(Math.abs(dez24Jur.id_verificado * 100 - 97.91) < 0.05);
  assert.ok(Math.abs(dez24Jur.tempo_fid1_meses - 3.99) < 0.05);

  const evalChv2024 = evaluatePlanPlant(snap, {
    codCeg: chv.cod_ceg,
    year: 2024,
    chartEndYear: 2027,
    hdfMode: 'teifa_reserve'
  });
  const dez24Chv = evalChv2024.monthlyMetrics[11];
  assert.ok(Math.abs(dez24Chv.id_verificado * 100 - 98.38) < 0.05);
  assert.ok(Math.abs(dez24Chv.tempo_fid1_meses - 8.70) < 0.05);
});

test('buildHorimetroRows classifica alertas CHT, preserva datas oficiais e expõe metadados PI', async () => {
  const { buildHorimetroRows } = await planModelPromise;

  const mppConfig = {
    plants: [
      {
        plantId: 18,
        plantPrefix: 'UHE',
        plantName: 'Jurumirim',
        complexName: 'Chavantes',
        codCeg: 'UHE.JUR.001',
        effectiveParams: {
          MPP0: { intervaloHoras: 21900 },
          MPP1: { intervaloHoras: 45000 },
          MPP2: { intervaloHoras: 90000 }
        }
      },
      {
        plantId: 14,
        plantPrefix: 'PCH',
        plantName: 'Palmeiras',
        complexName: 'Chavantes',
        codCeg: null,
        effectiveParams: {
          MPP0: { intervaloHoras: 21900 },
          MPP1: { intervaloHoras: 45000 },
          MPP2: { intervaloHoras: 90000 }
        }
      }
    ],
    units: [
      {
        plantId: 18,
        plantPrefix: 'UHE',
        complexName: 'Chavantes',
        plantName: 'Jurumirim',
        codCeg: 'UHE.JUR.001',
        unitId: 1801,
        unitName: 'UG-01',
        numeroUg: 1,
        horimetroAtual: 151396.8,
        horasDesdeUltimaMpp: 3.2 * 8760,
        mpp0Termino: '2022-09-02',
        mpp1Termino: '2017-09-28',
        modTermino: '2011-11-19',
        horimetroDesdeMpp1: 49068.9,
        horimetroDesdeMod: 98755.3,
        proxMpp0: '2027-11-28',
        proxMpp1: '2031-07-18',
        proxMpp2: '2026-08-24',
        fatorEfetivo: 0.7462,
        fatorUtilizacao: 0.7462,
        modoCalculo: 'PI',
        fatorOrigem: 'PI',
        piTag: '\\\\PI\\JUR\\UG01\\FU',
        fatorPi: 0.7462
      },
      {
        plantId: 14,
        plantPrefix: 'PCH',
        complexName: 'Chavantes',
        plantName: 'Palmeiras',
        codCeg: null,
        unitId: 1401,
        unitName: 'UG-01',
        numeroUg: 1,
        horimetroAtual: 79070,
        horasDesdeUltimaMpp: 1.2 * 8760,
        mpp0Termino: '2024-09-13',
        mpp1Termino: '2019-08-30',
        modTermino: '2019-08-30',
        horimetroDesdeMpp1: 32911,
        horimetroDesdeMod: 32911,
        proxMpp0: '2027-03-15',
        proxMpp1: '2028-10-16',
        proxMpp2: '2036-09-02',
        fatorEfetivo: 0.6036,
        fatorUtilizacao: 0.6036,
        modoCalculo: 'MANUAL',
        fatorOrigem: 'MANUAL'
      }
    ]
  };

  const res = buildHorimetroRows({
    mppConfig,
    selectedCegs: ['UHE.JUR.001'],
    selectedPolos: ['Polo Chavantes'],
    includePchs: true,
    referenceDate: '2026-10-01'
  });

  assert.equal(res.rows.length, 2);
  assert.equal(res.piStats.piConfigured, 1);
  assert.equal(res.piStats.piSynced, 1);

  const jurRow = res.rows[0];
  assert.equal(jurRow.mpp0Severity, 'danger');
  assert.equal(jurRow.mpp1Severity, 'danger');
  assert.equal(jurRow.mpp2Severity, 'danger');
  assert.equal(jurRow.fatorOrigem, 'PI');
  // Data planejada oficial preservada na coluna Próxima MPP2/MOD
  assert.equal(jurRow.proximaMpp2Mod, '2026-08-24');
  assert.equal(jurRow.nextFromScenario, false);
  // Horas desde MPP1/MPP2 consideram fator de utilização (não subtração bruta de datas)
  assert.ok(jurRow.horasDesdeMpp2Mod > 97000 && jurRow.horasDesdeMpp2Mod < 97500);
  assert.ok(jurRow.horasDesdeMpp1 > 58800 && jurRow.horasDesdeMpp1 < 59100);
  // Sugestões ancoradas na última MPP2/MOD (2011-11-19) como marco zero
  assert.equal(jurRow.mppMeta.zeroDate, '2011-11-19');
  assert.equal(jurRow.sugestaoMpp2Mod, '2025-08-22');
  assert.equal(jurRow.sugestaoMpp1, '2032-07-09');
  assert.equal(jurRow.sugestaoMpp0, '2024-05-16');
  assert.equal(jurRow.mppMeta.mpp2.plannedSource, 'official');
  assert.equal(jurRow.mppMeta.mpp1.hasMpp1AfterZero, true);

  const pchRow = res.rows[1];
  assert.equal(pchRow.isPch, true);
  // 2024-09-13 -> 2026-10-01 = 2,05 anos (82% de 2,5 anos -> warning)
  assert.equal(pchRow.mpp0Severity, 'warning');
  // 2019-08-30 -> 2026-10-01 = 62.136 h × 0,6036 = 37.505,3 h (83,3% de 45.000 h -> warning)
  assert.equal(pchRow.mpp1Severity, 'warning');
  assert.equal(pchRow.mpp2Severity, 'normal');
  assert.ok(Math.abs(pchRow.horasDesdeMpp1 - 37505.3) < 1);
  assert.ok(Math.abs(pchRow.horasDesdeMpp2Mod - 37505.3) < 1);
  // Sugestões ancoradas na última MPP2/MOD (2019-08-30) como marco zero
  assert.equal(pchRow.sugestaoMpp0, '2027-02-26');
  assert.equal(pchRow.sugestaoMpp1, '2028-03-01');
  assert.equal(pchRow.sugestaoMpp2Mod, '2036-09-01');
  // Mantém datas planejadas oficiais na exibição da coluna
  assert.equal(pchRow.proximaMpp0, '2027-03-15');
  assert.equal(pchRow.proximaMpp1, '2028-10-16');
  assert.equal(pchRow.proximaMpp2Mod, '2036-09-02');
});

test('evaluatePlanPlant expõe flowSeries e projectedSeries para TEIFa/TEIP e Entrada/Saída 60m', async () => {
  const { evaluatePlanPlant } = await planModelPromise;
  const dados = await buildMultiPlantFixture();

  const ev = evaluatePlanPlant(dados, {
    codCeg: 'UHE.CHV.001',
    year: 2027,
    chartEndYear: 2028,
    hdfMode: 'teifa_reserve'
  });

  assert.ok(Array.isArray(ev.projectedSeries) && ev.projectedSeries.length >= 24);
  assert.ok(Array.isArray(ev.flowSeries) && ev.flowSeries.length === ev.projectedSeries.length);

  const fev27 = ev.flowSeries.find((f) => f.mes === '2027-02');
  assert.ok(fev27);
  assert.equal(fev27.mesSaindo, '2022-02');
  assert.ok(fev27.entrandoProg >= 48);
  assert.equal(fev27.entrandoNeg, Number((-fev27.entrandoTotal).toFixed(6)));
  assert.equal(fev27.saldoMensal, Number((fev27.saindoTotal - fev27.entrandoTotal).toFixed(6)));
  assert.ok(Number.isFinite(fev27.teifa) && Number.isFinite(fev27.teip));
  assert.ok(Number.isFinite(fev27.saldoAcumulado));

  const html = fs.readFileSync(path.resolve(__dirname, '../public/fid-plan-simulator.html'), 'utf8');
  assert.equal(html.includes('id="ps-chart-fid1"'), false, 'fid-plan-simulator.html não deve mais conter o card de gráficos transferido para forecast.html');
  assert.equal(html.includes('id="ps-matrix-card"'), false, 'fid-plan-simulator.html não deve mais conter o card de quadros mensais transferido para forecast.html');
  for (const grp of ['ps-grp-mpp0', 'ps-grp-mpp1', 'ps-grp-mpp2']) {
    assert.equal(html.includes(grp), true, `fid-plan-simulator.html deve conter grupo ${grp}`);
  }
  assert.equal(/<h2[^>]*>\s*[1-6]\./.test(html), false, 'Títulos <h2> não devem conter numeração 1..6');

  assert.equal(html.includes('id="btn-ps-horimetro-png"'), true, 'fid-plan-simulator.html deve conter #btn-ps-horimetro-png');

  const js = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-plan-simulator.js'), 'utf8');
  assert.match(js, /\.\/fid-plan-model\.mjs\?v=\d{8}-\d+/);

  const forecastHtml = fs.readFileSync(path.resolve(__dirname, '../public/forecast.html'), 'utf8');
  for (const mode of ['data-chart-mode="id"', 'data-chart-mode="fid"', 'data-chart-mode="fid1"', 'data-chart-mode="taxas"', 'data-chart-mode="targets"']) {
    assert.equal(forecastHtml.includes(mode), true, `forecast.html deve conter ${mode}`);
  }
  assert.match(forecastHtml, /class="sim-seg is-active" data-chart-mode="id"/);
  assert.doesNotMatch(forecastHtml, /data-chart-mode="fluxo"/);
  for (const tab of ['data-forecast-tab="fid"', 'data-forecast-tab="id"', 'data-forecast-tab="hdp"', 'data-forecast-tab="hdf"']) {
    assert.equal(forecastHtml.includes(tab), true, `forecast.html deve conter ${tab}`);
  }
  assert.equal(forecastHtml.includes('data-forecast-tab="ctg"'), false);
  assert.equal(forecastHtml.includes('ps-hdf-memory'), false);
  assert.equal(forecastHtml.includes('id="btn-ps-matrix-expand"'), true, 'forecast.html deve conter #btn-ps-matrix-expand');
  assert.equal(forecastHtml.includes('id="btn-ps-matrix-collapse"'), true, 'forecast.html deve conter #btn-ps-matrix-collapse');
  assert.equal(forecastHtml.includes('id="btn-ps-matrix-png"'), true, 'forecast.html deve conter #btn-ps-matrix-png');
  const forecastJs = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  assert.match(forecastJs, /\.\/fid-plan-model\.mjs\?v=\d{8}-\d+/);
  assert.doesNotMatch(forecastJs, /fid-flow-tooltip|renderChartFluxo/);
  assert.equal(forecastJs.includes('saveAsImage'), true);
  assert.equal(forecastJs.includes('myResetY'), true);
});

test('CTG_BY_CEG e resolveCtgOnsMeta exibem Salto Grande preservando alias SALTO GRANDE SP', () => {
  const { CTG_BY_CEG, resolveCtgOnsMeta } = require('../backend/services/onsCatalog');
  const sag = CTG_BY_CEG.get('UHE.PH.SP.002648-4.01');
  assert.ok(sag);
  assert.equal(sag.usina, 'Salto Grande');
  assert.equal(resolveCtgOnsMeta({ onsName: 'SALTO GRANDE SP' })?.cod_ceg, 'UHE.PH.SP.002648-4.01');
  assert.equal(resolveCtgOnsMeta({ shortName: 'Salto Grande' })?.cod_ceg, 'UHE.PH.SP.002648-4.01');
});

test('computeTableLayout distribui colSpan múltiplos e index.js não dispara auto-refresh periódico', async () => {
  const { computeTableLayout } = await import('../public/js/table-to-png.mjs');
  const layout = computeTableLayout(
    [
      [
        { text: 'Identificação & CHT', colSpan: 5, isHeader: true },
        { text: 'MPP0 (Calendário fixo 2,5 anos)', colSpan: 3, isHeader: true }
      ],
      [
        { text: 'Polo', colSpan: 1, isHeader: true },
        { text: 'UHE / PCH', colSpan: 1, isHeader: true },
        { text: 'UG', colSpan: 1, isHeader: true },
        { text: 'Horímetro', colSpan: 1, isHeader: true },
        { text: 'Fator', colSpan: 1, isHeader: true },
        { text: 'Última', colSpan: 1, isHeader: true },
        { text: 'Período', colSpan: 1, isHeader: true },
        { text: 'Próxima', colSpan: 1, isHeader: true }
      ],
      [
        { text: 'Chavantes', colSpan: 1 },
        { text: 'Salto Grande', colSpan: 1 },
        { text: 'UG-01', colSpan: 1 },
        { text: '12.345,6', colSpan: 1 },
        { text: '95,00%', colSpan: 1 },
        { text: '10/01/2025', colSpan: 1 },
        { text: '1,2 anos', colSpan: 1 },
        { text: '10/07/2027', colSpan: 1 }
      ]
    ],
    (txt) => String(txt || '').length * 7
  );
  assert.equal(layout.numCols, 8);
  assert.equal(layout.colWidths.length, 8);
  const mpp0Width = layout.colWidths[5] + layout.colWidths[6] + layout.colWidths[7];
  assert.ok(mpp0Width >= 'MPP0 (Calendário fixo 2,5 anos)'.length * 7 + 24);

  const indexJs = fs.readFileSync(path.resolve(__dirname, '../public/js/index.js'), 'utf8');
  assert.equal(indexJs.includes('startAutoRefresh'), false);
});

test('extractCleanCellText remove selos .ps-factor-tag na exportação PNG mantendo apenas o percentual', async () => {
  const { extractCleanCellText } = await import('../public/js/table-to-png.mjs');
  const makeCell = (badgeText, valueText) => {
    const createNode = () => {
      let badgeRemoved = false;
      return {
        querySelectorAll(selector) {
          if (selector === '.ps-factor-tag' && !badgeRemoved) {
            return [{ remove() { badgeRemoved = true; } }];
          }
          return [];
        },
        get textContent() {
          return badgeRemoved ? valueText : `${badgeText} ${valueText}`;
        }
      };
    };
    return { ...createNode(), cloneNode: () => createNode() };
  };

  assert.equal(extractCleanCellText(makeCell('PI', '81,83%'), ['.ps-factor-tag']), '81,83%');
  assert.equal(extractCleanCellText(makeCell('PI (pend.)', '100,00%'), ['.ps-factor-tag']), '100,00%');
  assert.equal(extractCleanCellText(makeCell('Manual', '95,00%'), ['.ps-factor-tag']), '95,00%');
  assert.equal(extractCleanCellText(makeCell('PI', '81,83%')), 'PI 81,83%');
});

test('extractSagerEventDescription limpa prefixos ONS/SAMUG/SGI e prioriza ocorrência técnica', () => {
  const { extractSagerEventDescription } = require('../backend/repositories/fidSimulatorRepository');

  // Prioriza ocorrência e prefixa equipamento quando ausente
  assert.equal(
    extractSagerEventDescription({
      ocorrencia: 'Atuação da proteção diferencial 87G.',
      equipamento: 'Gerador',
      comentarios: 'Verificado e Disponibilizado - ONS - SGI 123 - Texto secundário',
      estado: 'DAU'
    }),
    'Gerador: Atuação da proteção diferencial 87G.'
  );

  // Não duplica equipamento se já estiver contido na ocorrência
  assert.equal(
    extractSagerEventDescription({
      ocorrencia: 'Falha no regulador de tensão da UG-02',
      equipamento: 'Regulador de Tensão'
    }),
    'Falha no regulador de tensão da UG-02'
  );

  // Limpa prefixos administrativos de SAGER e SGI
  assert.equal(
    extractSagerEventDescription({
      comentarios: [
        'Novo Evento Incluído - ONS\\ons\\tulio 28/03/2025 09:36 - Novo Evento Incluído por Tulio (ONS) em 28/03/2025',
        'Verificado e Disponibilizado - ONS\\ons\\gustavo.leao 08/05/2025 11:55 - SGI Nº 28.070/2025 - Corrigir vazamento na junta deslizante.',
        'Acordado - AGE\\ggarcia 08/05/2025 14:03 - SGI Nº 28.070/2025 - Corrigir vazamento na junta deslizante.'
      ].join('\n'),
      estado: 'DUR'
    }),
    'Corrigir vazamento na junta deslizante.'
  );

  // Fallback amigável por estado/condição
  assert.equal(extractSagerEventDescription({ estado: 'DPR' }), 'Desligamento programado (DPR)');
  assert.equal(extractSagerEventDescription({ estado: 'DAU' }), 'Desligamento automático (DAU)');
  assert.equal(extractSagerEventDescription({ condicao: 'RFO' }), 'Restrição forçada (HEDF)');
});

test('buildMonthlyFlowEventsIndex ordena eventos históricos (SAGER/ONS) e futuros (Plano/Simulado/Manual/Reserva) em ordem decrescente', async () => {
  const { buildMonthlyFlowEventsIndex, renderFlowImpactTooltip } = await flowTooltipPromise;
  const { evaluatePlanPlant } = await planModelPromise;
  const { projetar } = await enginePromise;
  const dados = await buildMultiPlantFixture();

  // Adiciona histórico em 2022-02 (mês que sai da janela em 2027-02) para testar saída com SAGER + resíduo ONS
  dados.horas.push(
    { cod_ceg: 'UHE.CHV.001', data: '2022-02-01', ug: 1, potencia_ug_mw: 103.5, HDP: 90, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, HP: 672 },
    { cod_ceg: 'UHE.CHV.001', data: '2022-02-01', ug: 2, potencia_ug_mw: 103.5, HDP: 0, HDF: 30, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, HP: 672 },
    { cod_ceg: 'UHE.CHV.001', data: '2022-02-01', ug: 3, potencia_ug_mw: 103.5, HDP: 12, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, HP: 672 }
  );
  dados.sager_eventos = [
    { cod_ceg: 'UHE.CHV.001', mes: '2022-02', ug: 2, estado: 'DAU', prog: 0, forc: 30, hdp: 0, hedp: 0, hdf: 30, hedf: 0, descricao: 'Trip proteção 86E' },
    { cod_ceg: 'UHE.CHV.001', mes: '2022-02', ug: 1, estado: 'DPR', prog: 90, forc: 0, hdp: 90, hedp: 0, hdf: 0, hedf: 0, descricao: 'Inspeção MPP-1 na turbina' }
  ];

  // Adiciona eventos futuros detalhados (oficial + simulado ALL UGs + edição manual + célula zerada)
  dados.manutencoes_eventos = [
    {
      id_evento: 101,
      cod_ceg: 'UHE.CHV.001',
      numero_ug: 1,
      tipo_manut: 'MPP0',
      descricao_breve: 'Revisão MPP0 UG-01',
      data_inicio: '2027-02-01',
      data_fim: '2027-02-02',
      horas_brutas: 48,
      expurgo_horas: 0,
      ativa_no_plano: true
    },
    {
      id_evento: 102,
      cod_ceg: 'UHE.CHV.001',
      numero_ug: 2,
      tipo_manut: 'MPAIE',
      descricao_breve: 'Ensaio regulador UG-02',
      data_inicio: '2027-02-10',
      data_fim: '2027-02-10',
      horas_brutas: 24,
      expurgo_horas: 0,
      ativa_no_plano: true
    }
  ];

  const eventosSimulados = [{
    _uid: 'sim-all',
    cod_ceg: 'UHE.CHV.001',
    ug: 'ALL',
    tipo_codigo: 'MPA',
    campo_impacto: 'HDP',
    data_inicio: '2027-02-15',
    data_fim: '2027-02-15',
    horas_brutas: 24,
    expurgo_horas: 0,
    descricao: 'Manobra geral subestação'
  }];
  // Zera UG-04 em 2027-02 e adiciona edição manual em UG-03
  const edicoesManuais = {
    '2027-02|4': null,
    '2027-02|3': { HDP: 36 }
  };

  const edicoes = {
    '2027-02|1': { HDP: 72 },
    '2027-02|2': { HDP: 48 },
    '2027-02|3': { HDP: 36 }
  };
  const proj = projetar(dados, 'UHE.CHV.001', 12, edicoes);
  const idx = buildMonthlyFlowEventsIndex({
    dados,
    codCeg: 'UHE.CHV.001',
    horizonte: 12,
    proj,
    incluirPlano: true,
    aplicarExpurgos: true,
    eventosSimulados,
    edicoesManuais,
    usedHdfReserve: true,
    hdfReserveHoursByMonth: { '2027-02': 4 }
  });

  // Histórico 2022-02: 90h (UG-01), 30h (UG-02), 12h resíduo (UG-03) em ordem decrescente
  const histEvs = idx.get('2022-02');
  assert.ok(Array.isArray(histEvs) && histEvs.length === 3);
  assert.deepEqual(histEvs.map((e) => e.ug), ['UG-01', 'UG-02', 'UG-03']);
  assert.deepEqual(histEvs.map((e) => e.horas), [90, 30, 12]);

  // Futuro 2027-02: Todas UGs (3 UGs × 24 = 72h), UG-01 (48h), UG-02 (24h), UG-03 Manual (12h), Reserva TEIFa (4h)
  const futEvs = idx.get('2027-02');
  assert.ok(Array.isArray(futEvs) && futEvs.length >= 4);
  for (let i = 1; i < futEvs.length; i += 1) {
    assert.ok(futEvs[i - 1].horas >= futEvs[i].horas, 'Eventos futuros devem estar em ordem decrescente');
  }
  assert.equal(futEvs[0].ug, 'Todas UGs (3)');
  assert.equal(futEvs[0].horas, 72);
  assert.equal(futEvs.some((e) => e.origem === 'Manual' && e.ug === 'UG-03'), true);
  assert.equal(futEvs.some((e) => e.origem === 'Reserva TEIFa' && e.horas === 4), true);

  // evaluatePlanPlant preenche leavingEvents e enteringEvents em flowSeries
  const planEval = evaluatePlanPlant(dados, {
    codCeg: 'UHE.CHV.001',
    year: 2027,
    chartEndYear: 2028,
    hdfMode: 'teifa_reserve'
  });
  const fev27 = planEval.flowSeries.find((f) => f.mes === '2027-02');
  assert.ok(fev27);
  assert.ok(Array.isArray(fev27.leavingEvents) && fev27.leavingEvents.length === 3);
  assert.ok(Array.isArray(fev27.enteringEvents) && fev27.enteringEvents.length >= 2);

  // Renderização da tooltip estilo Gantt com seções separadas, ordenação decrescente, overflow e escape XSS
  const html = renderFlowImpactTooltip({
    plantName: 'Chavantes <Teste>',
    monthLabel: 'Fev/27',
    leavingMonthLabel: 'Fev/22',
    saindoTotal: 132,
    saindoProg: 102,
    saindoForc: 30,
    entrandoTotal: 160,
    entrandoProg: 156,
    entrandoForc: 4,
    saldoMensal: -28,
    saldoAcumulado: 512.4,
    saldoAcumuladoDias: 21.35,
    fidBruto: 1.0312,
    leavingEvents: histEvs,
    enteringEvents: [
      { ug: 'UG-01', tipo: 'MPP0', categoria: 'prog', origem: 'Plano Oficial', descricao: 'Evento <menor>', horas: 10 },
      { ug: 'UG-02', tipo: 'DAU', categoria: 'forc', origem: 'Simulado', descricao: 'Evento maior', horas: 80 },
      { ug: 'UG-03', tipo: 'MPP1', categoria: 'prog', origem: 'Plano Oficial', descricao: 'Evento médio', horas: 40 }
    ],
    maxEventsPerSection: 2
  });

  assert.equal(html.includes('flow-tooltip'), true);
  assert.equal(html.includes('Chavantes &lt;Teste&gt;'), true);
  assert.equal(html.includes('Evento &lt;menor&gt;'), false); // está no overflow (+1 outro evento)
  assert.equal(html.includes('+ 1 outro evento (+12,0 h)'), true);
  assert.equal(html.includes('+ 1 outro evento (-10,0 h)'), true);
  assert.ok(html.indexOf('flow-tip-section is-positive') < html.indexOf('flow-tip-section is-negative'));
  assert.ok(html.indexOf('Evento maior') < html.indexOf('Evento médio'));
});

test('buildMonthlyFlowEventsIndex e renderFlowImpactTooltip ordenam apenas pelas horas líquidas que impactam ID/FID (ignorando expurgos)', async () => {
  const { buildMonthlyFlowEventsIndex, renderFlowImpactTooltip } = await flowTooltipPromise;
  const { projetar } = await enginePromise;
  const dados = await buildMultiPlantFixture();

  // 1) Mês histórico (2022-03): horas expurgadas (HRD/HDCE) não devem entrar na contagem nem na ordenação
  dados.horas.push(
    { cod_ceg: 'UHE.CHV.001', data: '2022-03-01', ug: 1, potencia_ug_mw: 103.5, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 400, HDCE: 200, HP: 744 },
    { cod_ceg: 'UHE.CHV.001', data: '2022-03-01', ug: 2, potencia_ug_mw: 103.5, HDP: 80, HDF: 0, HEDP: 0, HEDF: 0, HRD: 300, HDCE: 0, HP: 744 },
    { cod_ceg: 'UHE.CHV.001', data: '2022-03-01', ug: 3, potencia_ug_mw: 103.5, HDP: 120, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, HP: 744 }
  );

  // 2) Eventos oficiais futuros em 2027-03:
  // - GIS 100% expurgado (480h brutas, 480h expurgo -> 0h impacto)
  // - GIM parcialmente expurgado (480h brutas, 420h expurgo -> 60h impacto)
  // - GUM sem expurgo (120h brutas, 0h expurgo -> 120h impacto)
  dados.manutencoes_eventos = [
    {
      id_evento: 201,
      cod_ceg: 'UHE.CHV.001',
      numero_ug: 1,
      tipo_manut: 'GIS',
      classificador: 'GIS',
      descricao_breve: 'Evento 100% expurgado GIS',
      data_inicio: '2027-03-01',
      data_fim: '2027-03-20',
      horas_brutas: 480,
      expurgo_horas: 480,
      ativa_no_plano: true
    },
    {
      id_evento: 202,
      cod_ceg: 'UHE.CHV.001',
      numero_ug: 2,
      tipo_manut: 'MOD',
      classificador: 'GIM',
      descricao_breve: 'Modernização parcial GIM',
      data_inicio: '2027-03-01',
      data_fim: '2027-03-20',
      horas_brutas: 480,
      expurgo_horas: 420,
      ativa_no_plano: true
    },
    {
      id_evento: 203,
      cod_ceg: 'UHE.CHV.001',
      numero_ug: 3,
      tipo_manut: 'MPP0',
      classificador: 'GUM',
      descricao_breve: 'Inspeção MPP0 integral',
      data_inicio: '2027-03-01',
      data_fim: '2027-03-05',
      horas_brutas: 120,
      expurgo_horas: 0,
      ativa_no_plano: true
    }
  ];

  // 3) Eventos simulados futuros em 2027-03:
  // - 100% expurgado (240h brutas, 240h expurgo -> 0h impacto)
  // - parcialmente expurgado (240h brutas, 200h expurgo -> 40h impacto)
  // - sem expurgo (90h brutas -> 90h impacto)
  const eventosSimulados = [
    {
      _uid: 'sim-exp-full',
      cod_ceg: 'UHE.CHV.001',
      ug: '4',
      tipo_codigo: 'GIS',
      campo_impacto: 'HDP',
      data_inicio: '2027-03-01',
      data_fim: '2027-03-10',
      horas_brutas: 240,
      expurgada: true,
      expurgo_horas: 240,
      descricao: 'Simulado 100% expurgado'
    },
    {
      _uid: 'sim-exp-part',
      cod_ceg: 'UHE.CHV.001',
      ug: '4',
      tipo_codigo: 'GIM',
      campo_impacto: 'HDP',
      data_inicio: '2027-03-11',
      data_fim: '2027-03-20',
      horas_brutas: 240,
      expurgada: true,
      expurgo_horas: 200,
      descricao: 'Simulado parcial GIM'
    },
    {
      _uid: 'sim-no-exp',
      cod_ceg: 'UHE.CHV.001',
      ug: '1',
      tipo_codigo: 'MPA',
      campo_impacto: 'HDP',
      data_inicio: '2027-03-21',
      data_fim: '2027-03-25',
      horas_brutas: 90,
      expurgada: false,
      expurgo_horas: 0,
      descricao: 'Simulado sem expurgo'
    }
  ];

  const edicoes = {
    '2027-03|1': { HDP: 90, HRD: 480 },
    '2027-03|2': { HDP: 60, HRD: 420 },
    '2027-03|3': { HDP: 120 },
    '2027-03|4': { HDP: 40, HRD: 440 }
  };
  const proj = projetar(dados, 'UHE.CHV.001', 12, edicoes);
  const idx = buildMonthlyFlowEventsIndex({
    dados,
    codCeg: 'UHE.CHV.001',
    horizonte: 12,
    proj,
    incluirPlano: true,
    aplicarExpurgos: true,
    eventosSimulados
  });

  // Histórico: UG-01 (0h líquidas, 600h expurgadas) omitida; UG-03 (120h) antes de UG-02 (80h, apesar de 300h HRD)
  const histEvs = idx.get('2022-03');
  assert.ok(Array.isArray(histEvs));
  assert.deepEqual(histEvs.map((e) => e.ug), ['UG-03', 'UG-02']);
  assert.deepEqual(histEvs.map((e) => e.horas), [120, 80]);

  // Futuro: 100% expurgados omitidos; ordenação pelas horas líquidas: 120h -> 90h -> 60h -> 40h
  const futEvs = idx.get('2027-03');
  assert.ok(Array.isArray(futEvs));
  assert.deepEqual(
    futEvs.map((e) => ({ desc: e.descricao, horas: e.horas })),
    [
      { desc: 'Inspeção MPP0 integral', horas: 120 },
      { desc: 'Simulado sem expurgo', horas: 90 },
      { desc: 'Modernização parcial GIM', horas: 60 },
      { desc: 'Simulado parcial GIM', horas: 40 }
    ]
  );

  const html = renderFlowImpactTooltip({
    plantName: 'Chavantes',
    monthLabel: 'Mar/27',
    leavingMonthLabel: 'Mar/22',
    saindoTotal: 200,
    entrandoTotal: 310,
    saldoMensal: -110,
    leavingEvents: histEvs,
    enteringEvents: futEvs,
    maxEventsPerSection: 6
  });

  assert.equal(html.includes('Evento 100% expurgado GIS'), false);
  assert.equal(html.includes('Simulado 100% expurgado'), false);
  assert.ok(html.indexOf('Inspeção MPP0 integral') < html.indexOf('Simulado sem expurgo'));
  assert.ok(html.indexOf('Simulado sem expurgo') < html.indexOf('Modernização parcial GIM'));
  assert.ok(html.indexOf('Modernização parcial GIM') < html.indexOf('Simulado parcial GIM'));
});

test('buildHorimetroPlantsCatalog e buildHorimetroRows isolam PCHs como usinas independentes e filtram por UG selecionada', async () => {
  const { buildHorimetroPlantsCatalog, buildHorimetroRows } = await planModelPromise;

  const dados = {
    usinas: [
      { cod_ceg: 'UHE.JUR.001', plantId: 18, usina: 'Jurumirim', sigla: 'JUR', polo: 'Polo Chavantes' }
    ]
  };
  const mppConfig = {
    plants: [
      { plantId: 18, plantPrefix: 'UHE', plantName: 'Jurumirim', plantAcronym: 'JUR', complexName: 'Chavantes', codCeg: 'UHE.JUR.001' },
      { plantId: 14, plantPrefix: 'PCH', plantName: 'Palmeiras', plantAcronym: 'PAL', complexName: 'Chavantes', codCeg: null },
      { plantId: 15, plantPrefix: 'PCH', plantName: 'Retiro', plantAcronym: 'RET', complexName: 'Chavantes', codCeg: null }
    ],
    units: [
      { plantId: 18, plantPrefix: 'UHE', complexName: 'Chavantes', plantName: 'Jurumirim', codCeg: 'UHE.JUR.001', unitId: 1802, unitName: 'UG-02', numeroUg: 2 },
      { plantId: 18, plantPrefix: 'UHE', complexName: 'Chavantes', plantName: 'Jurumirim', codCeg: 'UHE.JUR.001', unitId: 1801, unitName: 'UG-01', numeroUg: 1 },
      { plantId: 14, plantPrefix: 'PCH', complexName: 'Chavantes', plantName: 'Palmeiras', codCeg: null, unitId: 1401, unitName: 'UG-01', numeroUg: 1 },
      { plantId: 15, plantPrefix: 'PCH', complexName: 'Chavantes', plantName: 'Retiro', codCeg: null, unitId: 1501, unitName: 'UG-01', numeroUg: 1 }
    ]
  };

  const catalog = buildHorimetroPlantsCatalog(dados, mppConfig);
  assert.deepEqual(
    catalog.map((p) => ({ key: p.key, usina: p.usina, isPch: p.isPch, polo: p.polo })),
    [
      { key: 'UHE.JUR.001', usina: 'Jurumirim', isPch: false, polo: 'Polo Chavantes' },
      { key: 'pch:14', usina: 'Palmeiras', isPch: true, polo: 'Polo Chavantes' },
      { key: 'pch:15', usina: 'Retiro', isPch: true, polo: 'Polo Chavantes' }
    ]
  );
  assert.deepEqual(catalog[0].units.map((u) => u.unitName), ['UG-01', 'UG-02']);

  // Selecionando apenas Jurumirim (sem PCHs selecionadas): Palmeiras e Retiro não devem vir juntas
  const onlyJur = buildHorimetroRows({
    mppConfig,
    selectedCegs: ['UHE.JUR.001'],
    selectedPchPlantIds: [],
    referenceDate: '2026-10-01'
  });
  assert.deepEqual(onlyJur.rows.map((r) => `${r.plantName}:${r.unitName}`), ['Jurumirim:UG-02', 'Jurumirim:UG-01']);

  // Selecionando apenas PCH Palmeiras
  const onlyPalmeiras = buildHorimetroRows({
    mppConfig,
    selectedCegs: [],
    selectedPchPlantIds: [14],
    referenceDate: '2026-10-01'
  });
  assert.deepEqual(onlyPalmeiras.rows.map((r) => `${r.plantName}:${r.unitName}`), ['Palmeiras:UG-01']);

  // Filtrando apenas UG-02 de Jurumirim + UG-01 de Retiro
  const filteredUgs = buildHorimetroRows({
    mppConfig,
    selectedCegs: ['UHE.JUR.001'],
    selectedPchPlantIds: [15],
    selectedUnitIds: [1802, 1501],
    referenceDate: '2026-10-01'
  });
  assert.deepEqual(filteredUgs.rows.map((r) => `${r.plantName}:${r.unitName}`), ['Jurumirim:UG-02', 'Retiro:UG-01']);

  // Verifica que o checkbox antigo "Incluir PCHs do polo" foi removido e o seletor de UGs está presente
  const html = fs.readFileSync(path.resolve(__dirname, '../public/fid-plan-simulator.html'), 'utf8');
  assert.equal(html.includes('ps-include-pchs'), false);
  const js = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-plan-simulator.js'), 'utf8');
  assert.equal(js.includes('data-ug-toggle'), true);
  assert.equal(js.includes('buildHorimetroPlantsCatalog'), true);
});
