const assert = require('node:assert/strict');
const { test } = require('node:test');

const engine = import('../public/js/fid-engine.mjs');
const event = {
  data_inicio: '2026-12-01',
  data_fim: '2026-12-01',
  campo_impacto: 'HDF',
  horas_brutas: 12.345678,
  expurgada: true,
  expurgo_horas: 0.123456,
  destino_expurgo: 'HRD'
};

test('forced outage preserves six decimals in gross, excluded and net hours', async () => {
  const { ratearManutencaoSimulada } = await engine;
  const result = ratearManutencaoSimulada(event);
  assert.equal(result.horas_brutas, 12.345678);
  assert.equal(result.expurgo_horas, 0.123456);
  assert.equal(result.indisponibilidade_horas, 12.222222);
  assert.equal(result.meses[0].HDF, 12.222222);
  assert.equal(result.meses[0].HRD, 0.123456);
});

test('smallest supported forced outage (0.000001 h) remains nonzero', async () => {
  const { ratearManutencaoSimulada } = await engine;
  const result = ratearManutencaoSimulada({ ...event, horas_brutas: 0.000001, expurgada: false });
  assert.equal(result.horas_brutas, 0.000001);
  assert.equal(result.indisponibilidade_horas, 0.000001);
  assert.equal(result.meses[0].HDF, 0.000001);
});

test('planned and forced restrictions (HEDP/HEDF) preserve six decimal places', async () => {
  const { ratearManutencaoSimulada } = await engine;
  const hedf = ratearManutencaoSimulada({ ...event, campo_impacto: 'HEDF' });
  assert.equal(hedf.meses[0].HEDF, 12.222222);
  assert.equal(hedf.meses[0].HDF, 0);

  const hedp = ratearManutencaoSimulada({ ...event, campo_impacto: 'HEDP', destino_expurgo: 'HDCE' });
  assert.equal(hedp.meses[0].HEDP, 12.222222);
  assert.equal(hedp.meses[0].HDCE, 0.123456);
});

test('monthly allocation and horizon filtering preserve six decimals', async () => {
  const { ratearManutencaoSimulada } = await engine;
  const spanning = {
    ...event, data_inicio: '2026-12-31', data_fim: '2027-01-01',
    horas_brutas: 12.345678, expurgada: false
  };
  const result = ratearManutencaoSimulada(spanning);
  assert.deepEqual(result.meses.map((month) => month.HDF), [6.172839, 6.172839]);
  const filtered = ratearManutencaoSimulada(spanning, { mesMin: '2027-01', mesMax: '2027-01' });
  assert.equal(filtered.meses.length, 1);
  assert.equal(filtered.meses[0].HDF, 6.172839);
});

test('disabling exclusions preserves gross precision in the impact', async () => {
  const { ratearManutencaoSimulada } = await engine;
  const result = ratearManutencaoSimulada(event, { aplicarExpurgos: false });
  assert.equal(result.meses[0].HDF, 12.345678);
  assert.equal(result.meses[0].HRD, 0);
});

test('plan edition builder preserves six decimal places for HDP, HRD and HDCE', async () => {
  const { construirEdicoesPlano } = await engine;
  const edicoes = construirEdicoesPlano({
    mes_base: '2026-11',
    horas: [{ cod_ceg: 'TEST', data: '2026-11-01', ug: 1 }],
    manutencoes_mensal: [{
      cod_ceg: 'TEST',
      ug: 1,
      mes: '2026-12',
      hdp_programado: 10.123456,
      hrd_expurgado: 2.654321,
      hdce_expurgado: 0.000001,
      tem_mpp: true,
      tipos_manut: 'MPP1'
    }]
  }, 'TEST', 3, { aplicarExpurgos: true });
  assert.deepEqual(edicoes['2026-12|1'], {
    HDP: 10.123456,
    HRD: 2.654321,
    HDCE: 0.000001
  });
});

test('automatic duration and invalid hour validation still work', async () => {
  const { ratearManutencaoSimulada } = await engine;
  assert.equal(ratearManutencaoSimulada({ ...event, horas_brutas: '', expurgada: false }).horas_brutas, 24);
  const zero = ratearManutencaoSimulada({ ...event, horas_brutas: 0 });
  assert.equal(zero.horas_brutas, 0);
  assert.equal(zero.meses[0].HDF, 0);
  assert.equal(zero.meses[0].HRD, 0);
  assert.throws(() => ratearManutencaoSimulada({ ...event, horas_brutas: -1 }));
});

test('month-stepping ratearManutencaoSimulada matches day-by-day reference across leap years and partial expurgos', async () => {
  const { ratearManutencaoSimulada, resumirManutencaoSimulada, CAMPOS } = await engine;

  function referenceDayByDay(ev, opcoes = {}) {
    const dIni = new Date(`${ev.data_inicio}T00:00:00Z`);
    const dFim = new Date(`${ev.data_fim}T00:00:00Z`);
    const durOrig = Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1;
    const horasRaw = ev.horas_brutas !== '' && ev.horas_brutas != null ? Number(ev.horas_brutas) : durOrig * (ev.retorno_diario ? 12 : 24);
    const dur = opcoes.expandirDuracaoFracionaria && horasRaw > durOrig * 24 + 1e-7
      ? Math.max(durOrig, Math.ceil(horasRaw / 24 - 1e-9))
      : durOrig;
    const horasBrutas = Math.min(dur * 24, horasRaw);
    const expurgoTotal = ev.expurgada ? Math.min(horasBrutas, Math.max(0, Number(ev.expurgo_horas) || 0)) : 0;
    const taxaDia = Math.min(24, horasBrutas / dur);
    const aplicarExpurgos = opcoes.aplicarExpurgos !== false;
    const destExp = ev.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD';
    const campo = ev.campo_impacto || 'HDP';
    let expRest = expurgoTotal;
    const porMes = {};
    let diasIn = 0;
    let diasOut = 0;
    for (let i = 0; i < dur; i += 1) {
      const d = new Date(dIni.getTime() + i * 86400000);
      const m = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const expD = Math.min(taxaDia, expRest);
      const indD = Math.max(0, taxaDia - expD);
      expRest = Math.max(0, expRest - expD);
      if ((opcoes.mesMin && m < opcoes.mesMin) || (opcoes.mesMax && m > opcoes.mesMax)) {
        diasOut += 1;
        continue;
      }
      diasIn += 1;
      if (!porMes[m]) porMes[m] = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, dias: 0 };
      porMes[m].dias += 1;
      if (aplicarExpurgos) {
        if (expD > 0) porMes[m][destExp] += expD;
        if (indD > 0) porMes[m][campo] += indD;
      } else {
        porMes[m][campo] += expD + indD;
      }
    }
    const meses = Object.keys(porMes).sort().map((m) => {
      const out = { mes: m, dias: porMes[m].dias };
      for (const c of CAMPOS) out[c] = Number(porMes[m][c].toFixed(6));
      return out;
    });
    return { dias_no_horizonte: diasIn, dias_fora_horizonte: diasOut, meses };
  }

  const cases = [
    [
      { data_inicio: '2028-01-15', data_fim: '2028-04-10', campo_impacto: 'HDP', horas_brutas: 500.123456, expurgada: true, expurgo_horas: 213.654321, destino_expurgo: 'HRD' },
      { aplicarExpurgos: true }
    ],
    [
      { data_inicio: '2026-12-20', data_fim: '2027-03-05', campo_impacto: 'HDF', horas_brutas: '', retorno_diario: true, expurgada: true, expurgo_horas: 300, destino_expurgo: 'HDCE' },
      { aplicarExpurgos: true, mesMin: '2027-01', mesMax: '2027-02' }
    ],
    [
      { data_inicio: '2027-02-01', data_fim: '2028-03-01', campo_impacto: 'HEDP', horas_brutas: 4321.987654, expurgada: true, expurgo_horas: 1500.111111, destino_expurgo: 'HRD' },
      { aplicarExpurgos: false }
    ],
    [
      { data_inicio: '2028-02-28', data_fim: '2028-02-28', campo_impacto: 'HDP', horas_brutas: 60.5, expurgada: true, expurgo_horas: 30.25, destino_expurgo: 'HRD' },
      { aplicarExpurgos: true, expandirDuracaoFracionaria: true }
    ]
  ];

  for (const [ev, opts] of cases) {
    const actual = ratearManutencaoSimulada(ev, opts);
    const expected = referenceDayByDay(ev, opts);
    assert.equal(actual.dias_no_horizonte, expected.dias_no_horizonte);
    assert.equal(actual.dias_fora_horizonte, expected.dias_fora_horizonte);
    assert.deepEqual(actual.meses, expected.meses);

    const summary = resumirManutencaoSimulada(ev, opts);
    assert.equal(summary.duracao_dias, actual.duracao_dias);
    assert.equal(summary.horas_brutas, actual.horas_brutas);
    assert.equal(summary.expurgo_horas, actual.expurgo_horas);
    assert.equal(summary.indisponibilidade_horas, actual.indisponibilidade_horas);
    assert.equal(summary.destino_ons, actual.destino_ons);
  }
});

test('projetar margem_final matches calcularMargemHoras exactly', async () => {
  const { projetar, calcularMargemHoras, moverMes, horasMes } = await engine;
  const mesBase = '2026-11';
  const mensal = [];
  for (let i = -59; i <= 0; i += 1) {
    const mes = moverMes(mesBase, i);
    const hp = horasMes(mes);
    mensal.push({
      cod_ceg: 'TEST',
      mes,
      mes_valido: true,
      numerador_teifa: 170 * 2.5,
      denominador_teifa: 170 * (hp - 12),
      numerador_teip: 170 * 12,
      denominador_teip: 170 * hp
    });
  }
  const dados = {
    mes_base: mesBase,
    usinas: [{ cod_ceg: 'TEST', id_referencia: 0.9476 }],
    horas: [{ cod_ceg: 'TEST', data: '2026-11-01', ug: 1, potencia_ug_mw: 170 }],
    mensal
  };
  const edicoes = { '2027-01|1': { HDP: 120.5, HDF: 12.25 } };
  const proj = projetar(dados, 'TEST', 12, edicoes, 0.9476);
  const lastMes = proj.resultados[proj.resultados.length - 1].mes;
  const legacyMargem = calcularMargemHoras(dados, 'TEST', lastMes, edicoes, 0.9476);
  assert.deepEqual(proj.margem_final, legacyMargem);
});

test('plan edition builder maps hdf_forcado into HDF without rounding', async () => {
  const { construirEdicoesPlano } = await engine;
  const edicoes = construirEdicoesPlano({
    mes_base: '2026-11',
    horas: [{ cod_ceg: 'TEST', data: '2026-11-01', ug: 3 }],
    manutencoes_mensal: [{
      cod_ceg: 'TEST',
      ug: 3,
      mes: '2026-12',
      hdp_programado: 0,
      hdf_forcado: 6.607955,
      hrd_expurgado: 0,
      hdce_expurgado: 0,
      tem_mod: false,
      tem_mpp: false,
      tipos_manut: 'HDF'
    }]
  }, 'TEST', 3, { aplicarExpurgos: true });
  assert.deepEqual(edicoes['2026-12|3'], { HDF: 6.607955 });
});

test('construirEdicoesPlano preserves HDP and HRD over HDF when overlapping in a full month', async () => {
  const { construirEdicoesPlano } = await engine;
  const baseDados = {
    mes_base: '2026-11',
    horas: [
      { cod_ceg: 'TEST', data: '2026-11-01', ug: 1 },
      { cod_ceg: 'TEST', data: '2026-11-01', ug: 2 },
      { cod_ceg: 'TEST', data: '2026-11-01', ug: 3 }
    ],
    manutencoes_mensal: [
      {
        cod_ceg: 'TEST', ug: 1, mes: '2026-12',
        hdp_programado: 744, hdf_forcado: 6.607955, hrd_expurgado: 0, hdce_expurgado: 0,
        tem_mod: false, tem_mpp: true, tipos_manut: 'MPP2'
      },
      {
        cod_ceg: 'TEST', ug: 2, mes: '2026-12',
        hdp_programado: 0, hdf_forcado: 6.607955, hrd_expurgado: 744, hdce_expurgado: 0,
        tem_mod: true, tem_mpp: false, tipos_manut: 'MOD'
      },
      {
        cod_ceg: 'TEST', ug: 3, mes: '2026-12',
        hdp_programado: 240, hdf_forcado: 6.607955, hrd_expurgado: 48, hdce_expurgado: 0,
        tem_mod: false, tem_mpp: true, tipos_manut: 'MPP1'
      }
    ]
  };

  const withExp = construirEdicoesPlano(baseDados, 'TEST', 3, { aplicarExpurgos: true });
  assert.deepEqual(withExp['2026-12|1'], { HDP: 744 });
  assert.deepEqual(withExp['2026-12|2'], { HRD: 744 });
  assert.deepEqual(withExp['2026-12|3'], { HDP: 240, HDF: 6.607955, HRD: 48 });

  const noExp = construirEdicoesPlano(baseDados, 'TEST', 3, { aplicarExpurgos: false });
  assert.deepEqual(noExp['2026-12|1'], { HDP: 744 });
  assert.deepEqual(noExp['2026-12|2'], { HDP: 744 });
  assert.deepEqual(noExp['2026-12|3'], { HDP: 288, HDF: 6.607955 });
});
