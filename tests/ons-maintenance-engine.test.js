const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  CLASSIFICADORES_ONS,
  classificarOrigemOns,
  avaliarExpurgoEvento,
  normalizarEventoSql,
  agregarManutencoesMensal,
  calcularAuditoriaFranquias
} = require('../backend/services/onsMaintenanceEngine');

test('catalogo ONS possui 13 classificadores oficiais e alias GMP -> GIS', () => {
  assert.equal(CLASSIFICADORES_ONS.length, 13);
  const gmp = classificarOrigemOns('GMP');
  assert.equal(gmp.codigo, 'GIS');
  assert.equal(gmp.expurgo_integral, true);
  assert.equal(gmp.destino_expurgo, 'HRD');

  const gre = classificarOrigemOns('GRE');
  assert.equal(gre.destino_expurgo, 'HDCE');
  assert.equal(gre.expurgo_integral, true);
});

test('avaliarExpurgoEvento distingue GUM, GIS, GRE e GIM com expurgo parcial', () => {
  const gum = avaliarExpurgoEvento('GUM', 240, 0, true);
  assert.equal(gum.expurgo_horas, 0);
  assert.equal(gum.indisponibilidade_horas, 240);
  assert.equal(gum.destino_ons, 'HDP');

  const gis = avaliarExpurgoEvento('GIS', 240, 0, true);
  assert.equal(gis.expurgo_horas, 240);
  assert.equal(gis.indisponibilidade_horas, 0);
  assert.equal(gis.destino_ons, 'HRD');

  const gimParcial = avaliarExpurgoEvento('GIM', 240, 120, true);
  assert.equal(gimParcial.expurgo_horas, 120);
  assert.equal(gimParcial.indisponibilidade_horas, 120);
  assert.equal(gimParcial.destino_ons, 'HRD + HDP');
});

test('agregarManutencoesMensal aplica precedencia HDCE > HRD > HDP e teto 24h/dia', () => {
  const evHdp = normalizarEventoSql({
    PLAN_ID: 1, UHE_ID: 10, UHE: 'Jupiá', UG_ID: 101, UG: 'UG01',
    CLASSIFICACAO: 'GUM', TIPO: 'MPP', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-01-05', EXPURGO_HORAS: 0, RETORNO_DIARIO: 0
  });
  const evHdce = normalizarEventoSql({
    PLAN_ID: 2, UHE_ID: 10, UHE: 'Jupiá', UG_ID: 101, UG: 'UG01',
    CLASSIFICACAO: 'GRB', TIPO: 'OUTROS', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-02', TERMINO: '2027-01-03', EXPURGO_HORAS: 0, RETORNO_DIARIO: 0
  });
  const evCancelado = normalizarEventoSql({
    PLAN_ID: 3, UHE_ID: 10, UHE: 'Jupiá', UG_ID: 101, UG: 'UG01',
    CLASSIFICACAO: 'GUM', TIPO: 'MOD', STATUS: 'Cancelado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-01-10', EXPURGO_HORAS: 0, RETORNO_DIARIO: 0
  });

  const mensal = agregarManutencoesMensal([evHdp, evHdce, evCancelado]);
  assert.equal(mensal.length, 1);
  // 5 dias totais (120h), sendo 2 dias sobrepostos com GRB (48h HDCE) e 3 dias HDP (72h)
  assert.equal(mensal[0].horas_brutas, 120);
  assert.equal(mensal[0].hdce_expurgado, 48);
  assert.equal(mensal[0].hdp_programado, 72);
  assert.equal(mensal[0].horas_expurgadas, 48);
});

test('calcularAuditoriaFranquias audita GIM 8760h/UG (com tolerancia bissexto 24h) e GMT 360h x UGs', () => {
  const gimOk = normalizarEventoSql({
    PLAN_ID: 10, UHE_ID: 1, UHE: 'Ilha Solteira', UG_ID: 11, UG: 'UG01',
    CLASSIFICACAO: 'GIM', TIPO: 'MOD', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-12-31', EXPURGO_HORAS: 8760, RETORNO_DIARIO: 0
  });
  const gimExcedido = normalizarEventoSql({
    PLAN_ID: 11, UHE_ID: 1, UHE: 'Ilha Solteira', UG_ID: 12, UG: 'UG02',
    CLASSIFICACAO: 'GIM', TIPO: 'MOD', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2028-02-15', EXPURGO_HORAS: 9000, RETORNO_DIARIO: 0
  });
  const gmtJurumirim = normalizarEventoSql({
    PLAN_ID: 12, UHE_ID: 2, UHE: 'Jurumirim', UG_ID: 21, UG: 'UG01',
    CLASSIFICACAO: 'GMT', TIPO: 'MPP', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-03-01', TERMINO: '2027-03-20', EXPURGO_HORAS: 400, RETORNO_DIARIO: 0
  });

  const audit = calcularAuditoriaFranquias([gimOk, gimExcedido, gmtJurumirim]);
  const ug2 = audit.find((a) => a.classificador === 'GIM' && a.numero_ug === 2);
  const ug1 = audit.find((a) => a.classificador === 'GIM' && a.numero_ug === 1);
  const gmt = audit.find((a) => a.classificador === 'GMT');

  assert.equal(ug2.status, 'EXCEDIDO');
  assert.equal(ug1.status, 'NO_LIMITE');
  assert.equal(gmt.limite_franquia_horas, 720); // Jurumirim: 2 UGs × 360h
  assert.equal(gmt.status, 'OK');
});

test('normalizarEventoSql ignora unidades auxiliares (UGA-01 / UG PRINCIPAL = Nao) e aceita UG-01', () => {
  const auxByName = normalizarEventoSql({
    PLAN_ID: 20, UHE_ID: 1, UHE: 'JUP', UG_ID: 201, UG: 'UGA-01',
    CLASSIFICACAO: 'GUM', TIPO: 'MPP', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-01-05', EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  assert.equal(auxByName.ug_principal, false);
  assert.equal(auxByName.numero_ug, null);
  assert.equal(auxByName.ativa_no_plano, false);
  assert.equal(auxByName.no_escopo_ons, false);

  const auxByFlag = normalizarEventoSql({
    PLAN_ID: 21, UHE_ID: 17, UHE: 'GAR', UG_ID: 202, UG: 'UG-04', 'UG PRINCIPAL': 'Não',
    CLASSIFICACAO: 'GUM', TIPO: 'MPP', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-01-05', EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  assert.equal(auxByFlag.ug_principal, false);
  assert.equal(auxByFlag.ativa_no_plano, false);

  const mainUg = normalizarEventoSql({
    PLAN_ID: 22, UHE_ID: 10, UHE: 'CN1', UG_ID: 114, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GIS', TIPO: 'PRED', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-01-02', EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  assert.equal(mainUg.ug_principal, true);
  assert.equal(mainUg.numero_ug, 1);
  assert.equal(mainUg.no_escopo_ons, true);
  assert.equal(mainUg.ativa_no_plano, true);
  assert.equal(mainUg.expurgo_horas, 48);
  assert.equal(mainUg.indisponibilidade_horas, 0);
});

test('agregarManutencoesMensal preserva horas de duracoes fracionarias com TERMINO truncado no SQL', () => {
  const evFracionario = normalizarEventoSql({
    PLAN_ID: 852, UHE_ID: 16, UHE: 'STO', UG_ID: 301, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GUM', TIPO: 'PRED', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: '2026-12-29', TERMINO: '2026-12-29', DURACAO_DIAS: 1.5, EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  const mensal = agregarManutencoesMensal([evFracionario]);
  assert.equal(mensal.length, 1);
  assert.equal(mensal[0].horas_brutas, 36);
  assert.equal(mensal[0].hdp_programado, 36);
  assert.equal(mensal[0].dias_parados, 2);
});

test('calcularAuditoriaFranquias combina SAGER realizado com planejamento futuro sem dupla contagem e inclui GIS', () => {
  const sager = {
    cutoffDate: '2026-12-01',
    items: [
      { classificador: 'GIM', uhe_id: 2, cod_ceg: 'UHE.PH.SP.001120-7.01', usina: 'Ilha Solteira', polo: 'Polo Ilha Solteira', numero_ug: 2, qtd_eventos: 26, ano_min: 2018, ano_max: 2026, horas_hrd: 5493.58, horas_hdp: 0, horas_brutas: 5493.58 },
      { classificador: 'GIS', uhe_id: 2, cod_ceg: 'UHE.PH.SP.001120-7.01', usina: 'Ilha Solteira', polo: 'Polo Ilha Solteira', numero_ug: 1, qtd_eventos: 5, ano_min: 2021, ano_max: 2026, horas_hrd: 120.5, horas_hdp: 0, horas_brutas: 120.5 }
    ]
  };
  const evExecutadoPassado = normalizarEventoSql({
    PLAN_ID: 30, UHE_ID: 2, UHE: 'Ilha Solteira', UG_ID: 160, UG: 'UG-02',
    CLASSIFICACAO: 'GIM', TIPO: 'MOD', STATUS: 'Executado', PLANO: 'Sim',
    INICIO: '2026-01-01', TERMINO: '2026-03-01', EXPURGO_HORAS: 1440, RETORNO_DIARIO: 0
  });
  const evPlanejadoFuturo = normalizarEventoSql({
    PLAN_ID: 31, UHE_ID: 2, UHE: 'Ilha Solteira', UG_ID: 160, UG: 'UG-02',
    CLASSIFICACAO: 'GIM', TIPO: 'MOD', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2027-01-01', TERMINO: '2027-04-01', EXPURGO_HORAS: 2000, RETORNO_DIARIO: 0
  });

  const audit = calcularAuditoriaFranquias([evExecutadoPassado, evPlanejadoFuturo], sager);
  const gimUg2 = audit.find((a) => a.classificador === 'GIM' && a.numero_ug === 2);
  const gisUg1 = audit.find((a) => a.classificador === 'GIS' && a.numero_ug === 1);

  assert.equal(gimUg2.horas_realizadas_sager, 5493.58);
  assert.equal(gimUg2.horas_planejadas, 2000);
  assert.equal(gimUg2.horas_expurgo_declarado, 7493.58);
  assert.equal(gimUg2.saldo_franquia_horas, 1266.42);
  assert.equal(gimUg2.fonte, 'SAGER + Plano');
  assert.equal(gimUg2.status, 'NO_LIMITE');

  assert.equal(gisUg1.horas_realizadas_sager, 120.5);
  assert.equal(gisUg1.limite_franquia_horas, null);
  assert.equal(gisUg1.status, 'SEM_LIMITE');
});

test('normalizarEventoSql e agregarManutencoesMensal preservam horas fracionarias de HDF, zeros explicitos e campo_impacto HDF', () => {
  const hdfFrac = normalizarEventoSql({
    PLAN_ID: 901, UHE_ID: 2, UHE: 'ILS', UG_ID: 161, UG: 'UG-03', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GUM', TIPO: 'HDF', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2026-12-01', TERMINO: '2026-12-01', DURACAO_DIAS: 6.607955 / 24, EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  assert.equal(hdfFrac.campo_impacto, 'HDF');
  assert.equal(hdfFrac.destino_ons, 'HDF');
  assert.equal(hdfFrac.horas_brutas, 6.607955);
  assert.equal(hdfFrac.indisponibilidade_horas, 6.607955);

  const hdfZero = normalizarEventoSql({
    PLAN_ID: 902, UHE_ID: 2, UHE: 'ILS', UG_ID: 159, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GUM', TIPO: 'HDF', STATUS: 'Planejado', PLANO: 'Sim',
    INICIO: '2026-11-01', TERMINO: '2026-11-01', DURACAO_DIAS: 0, EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  assert.equal(hdfZero.campo_impacto, 'HDF');
  assert.equal(hdfZero.horas_brutas, 0);
  assert.equal(hdfZero.ativa_no_plano, false);

  const mensal = agregarManutencoesMensal([hdfFrac, hdfZero]);
  assert.equal(mensal.length, 1);
  assert.equal(mensal[0].hdf_forcado, 6.607955);
  assert.equal(mensal[0].hdp_programado, 0);
  assert.equal(mensal[0].horas_brutas, 6.607955);
});

test('agregarManutencoesMensal respeita horarios exatos em eventos encadeados (Jurumirim Nov/Dez 2026 sem HS residual)', () => {
  const ev1 = normalizarEventoSql({
    PLAN_ID: 383, UHE_ID: 12, UHE: 'JUR', UG_ID: 121, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GIM', TIPO: 'MPP2', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: new Date('2026-10-24T08:00:00.000Z'),
    TERMINO: new Date('2026-11-03T08:00:00.000Z'),
    DURACAO_DIAS: 10, EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  const ev2 = normalizarEventoSql({
    PLAN_ID: 11361, UHE_ID: 12, UHE: 'JUR', UG_ID: 121, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GIM', TIPO: 'MPP2', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: new Date('2026-11-03T08:00:00.000Z'),
    TERMINO: new Date('2026-12-09T20:00:00.000Z'),
    DURACAO_DIAS: 36.5, EXPURGO_HORAS: 876, RETORNO_DIARIO: ''
  });
  const ev3 = normalizarEventoSql({
    PLAN_ID: 11360, UHE_ID: 12, UHE: 'JUR', UG_ID: 121, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GIM', TIPO: 'MPP2', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: new Date('2026-12-09T20:00:00.000Z'),
    TERMINO: new Date('2026-12-17T16:30:00.000Z'),
    DURACAO_DIAS: 188.5 / 24, EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });

  assert.equal(ev1.data_inicio, '2026-10-24');
  assert.equal(ev1.data_inicio_ts, '2026-10-24T08:00:00.000Z');
  assert.equal(ev1.data_fim_ts, '2026-11-03T08:00:00.000Z');

  const mensal = agregarManutencoesMensal([ev1, ev2, ev3]);
  const out = mensal.find((m) => m.mes === '2026-10-01');
  const nov = mensal.find((m) => m.mes === '2026-11-01');
  const dez = mensal.find((m) => m.mes === '2026-12-01');

  assert.equal(out.hdp_programado, 184);
  assert.equal(out.hrd_expurgado, 0);

  // Novembro: 01..02 (48h) + 03 00:00-08:00 (8h) = 56h HDP; 03 08:00-24:00 (16h) + 04..30 (648h) = 664h HRD; total = 720h (HS = 0)
  assert.equal(nov.hdp_programado, 56);
  assert.equal(nov.hrd_expurgado, 664);
  assert.equal(nov.horas_brutas, 720);

  // Dezembro: 01..08 (192h) + 09 00:00-20:00 (20h) = 212h HRD; 09 20:00-24:00 (4h) + 10..16 (168h) + 17 00:00-16:30 (16.5h) = 188.5h HDP
  assert.equal(dez.hrd_expurgado, 212);
  assert.equal(dez.hdp_programado, 188.5);
  assert.equal(dez.horas_brutas, 400.5);
});

test('agregarManutencoesMensal aplica precedencia HDCE > HRD > HDP apenas na intersecao de horarios do mesmo dia', () => {
  const evHdp = normalizarEventoSql({
    PLAN_ID: 2001, UHE_ID: 12, UHE: 'JUR', UG_ID: 121, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GUM', TIPO: 'MPP2', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: '2026-11-03T00:00:00.000Z',
    TERMINO: '2026-11-03T12:00:00.000Z',
    EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  const evHrd = normalizarEventoSql({
    PLAN_ID: 2002, UHE_ID: 12, UHE: 'JUR', UG_ID: 121, UG: 'UG-01', 'UG PRINCIPAL': 'Sim',
    CLASSIFICACAO: 'GIS', TIPO: 'MPP2', STATUS: 'Programado', PLANO: 'Sim',
    INICIO: '2026-11-03T08:00:00.000Z',
    TERMINO: '2026-11-03T20:00:00.000Z',
    EXPURGO_HORAS: 0, RETORNO_DIARIO: ''
  });
  const mensal = agregarManutencoesMensal([evHdp, evHrd]);
  assert.equal(mensal.length, 1);
  // [00:00, 08:00) = 8h HDP; [08:00, 20:00) = 12h HRD (sobrescreve 08:00-12:00); total = 20h
  assert.equal(mensal[0].hdp_programado, 8);
  assert.equal(mensal[0].hrd_expurgado, 12);
  assert.equal(mensal[0].horas_brutas, 20);
});
