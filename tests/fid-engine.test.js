const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadMotor() {
  return import(pathToFileURL(path.join(__dirname, '../public/js/fid-engine.mjs')).href);
}

test('horasMes e moverMes respeitam anos bissextos e viradas de ano', async () => {
  const { horasMes, moverMes } = await loadMotor();
  assert.equal(horasMes('2024-02'), 29 * 24);
  assert.equal(horasMes('2025-02'), 28 * 24);
  assert.equal(horasMes('2026-10'), 31 * 24);
  assert.equal(moverMes('2026-12', 1), '2027-01');
  assert.equal(moverMes('2026-01', -1), '2025-12');
  assert.equal(moverMes('2026-10', -59), '2021-11');
});

test('projetar aplica ponderacao por potencia e exclui HRD/HDCE das taxas', async () => {
  const { projetar, moverMes, horasMes, calcularMargemHoras } = await loadMotor();
  const ceg = 'UHE.TESTE.01';
  const mesBase = '2026-10';
  const mensal = [];
  for (let i = -59; i <= 0; i += 1) {
    const mes = moverMes(mesBase, i);
    const hp = horasMes(mes);
    mensal.push({
      cod_ceg: ceg,
      mes: `${mes}-01`,
      mes_valido: true,
      numerador_teifa: 0,
      denominador_teifa: (100 + 200) * hp,
      numerador_teip: 0,
      denominador_teip: (100 + 200) * hp
    });
  }
  const dados = {
    mes_base: mesBase,
    usinas: [{ cod_ceg: ceg, id_referencia: 0.95 }],
    horas: [
      { cod_ceg: ceg, data: `${mesBase}-01`, ug: 1, potencia_ug_mw: 100 },
      { cod_ceg: ceg, data: `${mesBase}-01`, ug: 2, potencia_ug_mw: 200 }
    ],
    mensal
  };

  // HRD e HDCE puros não reduzem ID nem FID
  const resExpurgo = projetar(dados, ceg, 1, {
    '2026-11|1': { HRD: 120, HDCE: 100 }
  });
  assert.equal(resExpurgo.resultados[0].teifa, 0);
  assert.equal(resExpurgo.resultados[0].teip, 0);
  assert.equal(resExpurgo.resultados[0].id_verificado, 1);
  assert.equal(resExpurgo.resultados[0].fid_mra, 1);

  // HDP na UG de 200 MW pesa o dobro da UG de 100 MW
  const resUg1 = projetar(dados, ceg, 1, { '2026-11|1': { HDP: 100 } });
  const resUg2 = projetar(dados, ceg, 1, { '2026-11|2': { HDP: 100 } });
  assert.ok(Math.abs(resUg2.resultados[0].teip - 2 * resUg1.resultados[0].teip) < 1e-12);

  // Margem de segurança (headroom) positiva quando ID = 100% > ID_ref = 95%
  const margem = calcularMargemHoras(dados, ceg, '2026-11', {});
  assert.ok(margem.margem_horas_hdp_ug_media > 0);
  assert.ok(margem.margem_horas_hdf_ug_media > 0);

  // Projeção inclui saldo acumulado de horas para FID = 1 mês a mês, coerente com calcularMargemHoras
  const edicoes2m = { '2026-11|1': { HDP: 150 }, '2026-12|2': { HDP: 150 } };
  const proj2m = projetar(dados, ceg, 2, edicoes2m);
  const margemM1 = calcularMargemHoras(dados, ceg, '2026-11', edicoes2m);
  const margemM2 = calcularMargemHoras(dados, ceg, '2026-12', edicoes2m);
  assert.ok(Math.abs(proj2m.resultados[0].margem_horas_hdp_ug_media - margemM1.margem_horas_hdp_ug_media) < 1e-6);
  assert.ok(Math.abs(proj2m.resultados[1].margem_horas_hdp_ug_media - margemM2.margem_horas_hdp_ug_media) < 1e-6);
  // Entrar HDP no mês 2 reduz o saldo acumulado (ponderado por 200 MW / 150 MW = 200 h·UG média)
  assert.ok(proj2m.resultados[1].margem_horas_hdp_ug_media < proj2m.resultados[0].margem_horas_hdp_ug_media);

  // Erro ao exceder HP do mês
  assert.throws(() => projetar(dados, ceg, 1, { '2026-11|1': { HDP: 800 } }), /supera HP/);
});

test('ratearManutencaoSimulada consome expurgo cronologicamente e respeita retorno diario', async () => {
  const { ratearManutencaoSimulada } = await loadMotor();
  const r = ratearManutencaoSimulada({
    data_inicio: '2026-11-28',
    data_fim: '2026-12-03',
    campo_impacto: 'HDP',
    expurgada: true,
    expurgo_horas: 48,
    destino_expurgo: 'HRD',
    retorno_diario: false
  });
  assert.equal(r.duracao_dias, 6);
  assert.equal(r.horas_brutas, 144);
  assert.equal(r.expurgo_horas, 48);
  assert.equal(r.indisponibilidade_horas, 96);
  assert.equal(r.meses.length, 2);
  // Nov (28, 29, 30 = 3 dias = 72h): primeiros 2 dias (48h) viram HRD e 3º dia (24h) vira HDP
  assert.equal(r.meses[0].mes, '2026-11');
  assert.equal(r.meses[0].HRD, 48);
  assert.equal(r.meses[0].HDP, 24);
  // Dez (01, 02, 03 = 3 dias = 72h): integralmente HDP
  assert.equal(r.meses[1].mes, '2026-12');
  assert.equal(r.meses[1].HRD, 0);
  assert.equal(r.meses[1].HDP, 72);

  // Retorno diário = 12h/dia
  const rRet = ratearManutencaoSimulada({
    data_inicio: '2026-11-01',
    data_fim: '2026-11-05',
    retorno_diario: true
  });
  assert.equal(rRet.horas_brutas, 60);
});

test('calcularProjecao2028 respeita fatores, Itaipu, Pimental, Belo Monte e overrides', async () => {
  const { calcularProjecao2028 } = await loadMotor();
  const sinUsinas = [
    { id_sin: 'TAX165', faixa: 1, ugs: 6, teifa_pct: 5, teip_pct: 5, valida_calculo: true },
    { id_sin: 'SIN10', faixa: 1, ugs: 4, teifa_pct: 1, teip_pct: 2, valida_calculo: true },
    { id_sin: 'SIN76', faixa: 5, ugs: 18, teifa_pct: 6, teip_pct: 2, valida_calculo: true },
    { id_sin: 'SIN83-GERAL', faixa: 5, ugs: 20, teifa_pct: 1, teip_pct: 1, valida_calculo: false }
  ];
  const ref = { 1: { faixa_label: '≤ 29 MW', id_ref_2022_pct: 94.584 }, 5: { faixa_label: '499–1300 MW', id_ref_2022_pct: 95.545 } };

  const base = calcularProjecao2028(sinUsinas, ref, { incluirItaipu: true });
  assert.equal(base[0].ugs_sin, 10);
  assert.equal(base[4].ugs_sin, 38);

  const semPimentalEItaipu = calcularProjecao2028(sinUsinas, ref, {
    incluirItaipu: false,
    excluirPimental: true
  });
  assert.equal(semPimentalEItaipu[0].ugs_sin, 4);
  assert.equal(semPimentalEItaipu[4].ugs_sin, 18);

  const overrideBeloMonte = calcularProjecao2028(sinUsinas, ref, {
    incluirItaipu: true,
    overrides: { SIN76: false }
  });
  assert.equal(overrideBeloMonte[4].ugs_sin, 20);
});

test('ratearManutencaoSimulada e buildEventDaySlices respeitam horarios exatos sem diluir por dias inclusivos', async () => {
  const { ratearManutencaoSimulada, buildEventDaySlices, resolveDayPriorityIntervals } = await loadMotor();
  const r1 = ratearManutencaoSimulada({
    data_inicio: '2026-10-24',
    data_fim: '2026-11-03',
    data_inicio_ts: '2026-10-24T08:00:00.000Z',
    data_fim_ts: '2026-11-03T08:00:00.000Z',
    horas_brutas: 240,
    expurgada: false
  });
  assert.equal(r1.meses.length, 2);
  assert.equal(r1.meses[0].mes, '2026-10');
  assert.equal(r1.meses[0].HDP, 184);
  assert.equal(r1.meses[1].mes, '2026-11');
  assert.equal(r1.meses[1].HDP, 56);

  const r2 = ratearManutencaoSimulada({
    data_inicio: '2026-11-03',
    data_fim: '2026-12-09',
    data_inicio_ts: '2026-11-03T08:00:00.000Z',
    data_fim_ts: '2026-12-09T20:00:00.000Z',
    horas_brutas: 876,
    expurgada: true,
    expurgo_horas: 876,
    destino_expurgo: 'HRD'
  });
  assert.equal(r2.meses[0].mes, '2026-11');
  assert.equal(r2.meses[0].HRD, 664);
  assert.equal(r2.meses[1].mes, '2026-12');
  assert.equal(r2.meses[1].HRD, 212);

  // Dia 03/11 com eventos adjacentes [0, 8] HDP e [8, 24] HRD -> soma exata 24h
  const s1 = buildEventDaySlices({ data_inicio_ts: '2026-10-24T08:00:00.000Z', data_fim_ts: '2026-11-03T08:00:00.000Z' }, 240).slices.find((s) => s.diaIso === '2026-11-03');
  const s2 = buildEventDaySlices({ data_inicio_ts: '2026-11-03T08:00:00.000Z', data_fim_ts: '2026-12-09T20:00:00.000Z' }, 876).slices.find((s) => s.diaIso === '2026-11-03');
  const day = resolveDayPriorityIntervals([
    [s1.startH, s1.endH, 1],
    [s2.startH, s2.endH, 2]
  ]);
  assert.equal(day.hdpD, 8);
  assert.equal(day.hrdD, 16);
  assert.equal(day.bloqD, 24);
});
