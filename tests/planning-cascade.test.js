const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getPlanningCascade,
  aggregateCascadeGroups
} = require('../backend/repositories/planningCascadeRepository');
const db = require('../backend/config/database');
const fidSimulatorRepository = require('../backend/repositories/fidSimulatorRepository');
const { normalizarEventoSql, agregarManutencoesMensal } = require('../backend/services/onsMaintenanceEngine');

test('aggregateCascadeGroups agrupa por Legenda Gantt somando apenas HDP e HDF sem expurgo no ano', () => {
  const rows = [
    {
      PLAN_ID: 1,
      UHE_ID: 2,
      UHE: 'Ilha Solteira',
      UG_ID: 101,
      UG: 'UG-01',
      CLASSIFICACAO: 'GUM',
      TIPO: 'MPAIE',
      LEGENDA_GRAFICO: 'EMS',
      STATUS: 'Programado',
      INICIO: '2026-02-01',
      TERMINO: '2026-02-02',
      DURACAO_DIAS: 2,
      EXPURGO_HORAS: 0,
      PLANO: 'Sim'
    },
    {
      PLAN_ID: 2,
      UHE_ID: 2,
      UHE: 'Ilha Solteira',
      UG_ID: 102,
      UG: 'UG-02',
      CLASSIFICACAO: 'GUM',
      TIPO: 'MPAIE',
      LEGENDA_GRAFICO: 'EMS',
      STATUS: 'Planejado',
      INICIO: '2026-03-01',
      TERMINO: '2026-03-03',
      DURACAO_DIAS: 3,
      EXPURGO_HORAS: 24,
      PLANO: 'Sim'
    },
    {
      // 100% expurgada em 2026 (GIS integral) -> deve aparecer com 0.0 h se tiver legenda
      PLAN_ID: 3,
      UHE_ID: 2,
      UHE: 'Ilha Solteira',
      UG_ID: 103,
      UG: 'UG-03',
      CLASSIFICACAO: 'GIS',
      TIPO: 'MOD',
      LEGENDA_GRAFICO: 'Modern. #02',
      STATUS: 'Programado',
      INICIO: '2026-05-01',
      TERMINO: '2026-05-10',
      DURACAO_DIAS: 10,
      EXPURGO_HORAS: 0,
      PLANO: 'Sim'
    },
    {
      // HDF sem expurgo -> deve impactar ID e ir ao final dos grupos
      PLAN_ID: 4,
      UHE_ID: 2,
      UHE: 'Ilha Solteira',
      UG_ID: 104,
      UG: 'UG-04',
      CLASSIFICACAO: 'GUM',
      TIPO: 'HDF',
      LEGENDA_GRAFICO: 'HDF',
      STATUS: 'Planejado',
      INICIO: '2026-06-01',
      TERMINO: '2026-06-01',
      DURACAO_DIAS: 0.5,
      EXPURGO_HORAS: 0,
      PLANO: 'Sim'
    },
    {
      // Cancelado -> ignorado
      PLAN_ID: 5,
      UHE_ID: 2,
      UHE: 'Ilha Solteira',
      UG_ID: 105,
      UG: 'UG-05',
      CLASSIFICACAO: 'GUM',
      TIPO: 'MPP0',
      LEGENDA_GRAFICO: 'MPP0',
      STATUS: 'Cancelado',
      INICIO: '2026-04-01',
      TERMINO: '2026-04-05',
      DURACAO_DIAS: 5,
      EXPURGO_HORAS: 0,
      PLANO: 'Sim'
    }
  ];

  const result = aggregateCascadeGroups(rows.map(normalizarEventoSql), 2026);
  assert.equal(result.groups.length, 3);
  assert.equal(result.groups[0].label, 'EMS');
  assert.equal(result.groups[0].hours, 96); // 48h + (72h - 24h expurgo)
  assert.equal(result.groups[0].hdp, 96);
  assert.equal(result.groups[0].hdf, 0);
  assert.equal(result.groups[0].avgHours, 48);
  assert.equal(result.groups[0].maxHours, 48);
  assert.equal(result.groups[0].expurgoHours, 24);
  assert.equal(result.groups[0].unitCount, 2);
  assert.equal(result.groups[0].plantCount, 1);

  assert.equal(result.groups[1].label, 'Modern. #02');
  assert.equal(result.groups[1].hours, 0);
  assert.equal(result.groups[1].expurgoHours, 240);

  assert.equal(result.groups[2].label, 'HDF');
  assert.equal(result.groups[2].hours, 12);
  assert.equal(result.groups[2].hdf, 12);

  assert.equal(result.totalHours, 108);
  assert.equal(result.totalHdp, 96);
  assert.equal(result.totalHdf, 12);
  assert.equal(result.totalStats.eventCount, 4);
  assert.equal(result.totalStats.unitCount, 4);
  assert.equal(result.totalStats.maxHours, 48);
  assert.equal(result.totalStats.expurgoHours, 264);
});

test('Cascata usa a precedência ONS e distribui somente as horas que cabem no mês', async () => {
  const row = (id, unit, legend, type, days, lastDay = '01', expurgo = 0) => normalizarEventoSql({
    PLAN_ID: id, UHE_ID: 2, UHE: 'Ilha Solteira', UG: `UG-${unit}`,
    LEGENDA_GRAFICO: legend, TIPO: type, CLASSIFICACAO: expurgo ? 'GIM' : 'GUM',
    INICIO: '2027-01-01', TERMINO: `2027-01-${lastDay}`, DURACAO_DIAS: days, EXPURGO_HORAS: expurgo
  });
  const events = [
    row(1, 1, 'Modernização', 'MOD', 31, '31', 744),
    row(2, 1, 'HDF', 'HDF', 0.5),
    row(3, 2, 'Primeira', 'MPP0', 1),
    row(4, 2, 'Sobreposta', 'MOD', 1),
    row(5, 2, 'HDF', 'HDF', 0.5)
  ];
  const codCeg = events[0].cod_ceg;
  const { construirEdicoesPlano } = await import('../public/js/fid-engine.mjs');
  const dados = {
    mes_base: '2026-12',
    horas: [1, 2].map((ug) => ({ cod_ceg: codCeg, data: '2026-12', ug, potencia_ug_mw: 100 })),
    manutencoes_mensal: agregarManutencoesMensal(events)
  };
  const official = construirEdicoesPlano(dados, codCeg, 12);
  const result = aggregateCascadeGroups(events, 2027, 2027, new Map([[codCeg, official]]));
  assert.deepEqual(Object.fromEntries(result.groups.map((group) => [group.label, group.hours])), {
    'Modernização': 0, 'Primeira': 24, 'Sobreposta': 0, 'HDF': 12
  });
  assert.equal(result.totalHours, 36);
});

test('As barras com horas fracionárias fecham com o total exibido', () => {
  const events = [1, 2, 3].map((unit) => normalizarEventoSql({
    UHE_ID: 2, UHE: 'Ilha Solteira', UG: `UG-${unit}`,
    LEGENDA_GRAFICO: `Evento ${unit}`, TIPO: 'HDF', CLASSIFICACAO: 'GUM',
    INICIO: '2027-01-01', TERMINO: '2027-01-01', DURACAO_DIAS: 0.04 / 24
  }));
  const result = aggregateCascadeGroups(events, 2027);
  assert.deepEqual(result.groups.map((group) => group.hours), [0, 0.1, 0]);
  assert.deepEqual(result.groups.map((group) => group.hdf), [0, 0.1, 0]);
  assert.equal(result.totalHdf, 0.1);
  assert.equal(result.totalHours, 0.1);
});

test('buildCascadeBars monta cascata com apenas uma barra cinza para 5 anos atrás', async () => {
  const { buildCascadeBars } = await import('../public/js/planning-cascade.mjs');
  const { bars } = buildCascadeBars({
    year: 2026,
    endYear: 2026,
    groups: [
      { label: 'EMS', hours: 641.1, hdp: 641.1, hdf: 0, eventCount: 15 },
      { label: 'HDF', hours: 134.7, hdp: 0, hdf: 134.7, eventCount: 18, isForced: true }
    ],
    totalPlannedHours: 775.8,
    totalPlannedHdp: 641.1,
    totalPlannedHdf: 134.7,
    references: { onsRefPct: 94.76, prevDecYear: 2025, prevDecIdPct: 95.88, targetDecIdPct: 95.52 },
    goals: [
      { key: '120', label: 'Goal 120%', idPct: 95.49, hours: 9727.2 },
      { key: '100', label: 'Goal 100%', idPct: 95.17, hours: 12531.9 },
      { key: '80', label: 'Goal 80%', idPct: 94.94, hours: 14547.8 }
    ],
    leaving: { year: 2021, hours: 6155.5, hdp: 5046.6, hdf: 1108.9 }
  });

  // 2 grupos + 3 metas + 3 deltas + 1 barra cinza saindo = 9 barras (sem barra azul redundante)
  const leavingBars = bars.filter((b) => b.kind === 'leaving');
  assert.equal(leavingBars.length, 1);
  assert.equal(leavingBars[0].name, '2021 (Saindo)');
  assert.equal(leavingBars[0].value, 6155.5);

  // Segundo grupo começa no topo do primeiro e não existe barra planned_total
  assert.equal(bars[0].base, 0);
  assert.equal(bars[1].base, 641.1);
  assert.equal(bars.some((b) => b.kind === 'planned_total'), false);
  assert.equal(bars[2].kind, 'goal_delta');
});

async function buildCascadeForecastFixture(base = '2026-10') {
  const { horasMes, moverMes } = await import('../public/js/fid-engine.mjs');
  const usinas = [
    { plantId: 1, cod_ceg: 'UHE.ILS.001', usina: 'Ilha Solteira', sigla: 'ILS', id_referencia: 0.94 },
    { plantId: 2, cod_ceg: 'UHE.JUP.001', usina: 'Jupiá', sigla: 'JUP', id_referencia: 0.92 }
  ];
  const ugs = [
    { cod_ceg: 'UHE.ILS.001', ug: 1, potencia_mw: 170, plantId: 1, unitName: 'UG01' },
    { cod_ceg: 'UHE.ILS.001', ug: 2, potencia_mw: 170, plantId: 1, unitName: 'UG02' },
    { cod_ceg: 'UHE.JUP.001', ug: 1, potencia_mw: 110, plantId: 2, unitName: 'UG01' }
  ];
  const mensal = [];
  const horas = [];
  for (const u of usinas) {
    const plantUgs = ugs.filter((g) => g.cod_ceg === u.cod_ceg);
    const totalPot = plantUgs.reduce((s, g) => s + g.potencia_mw, 0);
    for (let i = -59; i <= 0; i += 1) {
      const mes = moverMes(base, i);
      const hp = horasMes(mes);
      const hdpPerUg = u.plantId === 1 ? 24 : 36;
      const hdfPerUg = 2;
      mensal.push({
        cod_ceg: u.cod_ceg,
        mes,
        mes_valido: true,
        numerador_teifa: totalPot * hdfPerUg,
        denominador_teifa: totalPot * (hp - hdpPerUg),
        numerador_teip: totalPot * hdpPerUg,
        denominador_teip: totalPot * hp
      });
      for (const g of plantUgs) {
        horas.push({
          cod_ceg: u.cod_ceg,
          data: mes,
          ug: g.ug,
          potencia_ug_mw: g.potencia_mw,
          HP: hp,
          HS: hp - hdpPerUg - hdfPerUg,
          HDP: hdpPerUg,
          HDF: hdfPerUg,
          HEDP: 0,
          HEDF: 0,
          HRD: 0,
          HDCE: 0
        });
      }
    }
  }
  const maintenance = [
    { cod_ceg: 'UHE.ILS.001', mes: '2026-11', ug: 1, hdp_programado: 48, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 },
    { cod_ceg: 'UHE.ILS.001', mes: '2027-03', ug: 1, hdp_programado: 240, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 },
    { cod_ceg: 'UHE.ILS.001', mes: '2027-06', ug: 2, hdp_programado: 120, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 },
    { cod_ceg: 'UHE.JUP.001', mes: '2027-05', ug: 1, hdp_programado: 180, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 },
    { cod_ceg: 'UHE.ILS.001', mes: '2028-04', ug: 1, hdp_programado: 300, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 },
    { cod_ceg: 'UHE.JUP.001', mes: '2028-08', ug: 1, hdp_programado: 160, hdf_forcado: 0, hedp_programado: 0, hedf_forcado: 0, hrd_expurgado: 0, hdce_expurgado: 0 }
  ];
  const manutencoes_eventos = maintenance.map((item, index) => {
    const plant = usinas.find((usina) => usina.cod_ceg === item.cod_ceg);
    const date = `${item.mes}-01`;
    return {
      ...normalizarEventoSql({
        PLAN_ID: index + 1, UHE_ID: plant.plantId, UHE: plant.usina, UG: `UG-${item.ug}`,
        LEGENDA_GRAFICO: 'HDP', CLASSIFICACAO: 'GUM', TIPO: 'MOD',
        INICIO: date, TERMINO: date, DURACAO_DIAS: item.hdp_programado / 24
      }),
      cod_ceg: item.cod_ceg
    };
  });
  return {
    mes_base: base, sql_conectado: true, usinas, ugs, mensal, horas, manutencoes_eventos,
    manutencoes_mensal: agregarManutencoesMensal(manutencoes_eventos)
  };
}

test('getPlanningCascade usa as mesmas metas anuais do Forecast, em horas e ID', async (t) => {
  const dados = await buildCascadeForecastFixture('2026-10');
  const { evaluateAvailabilityTargets, consolidateAvailabilityTargets } = await import('../public/js/fid-plan-model.mjs');

  let fidCalls = 0;
  t.mock.method(fidSimulatorRepository, 'getFidSimulatorData', async () => {
    fidCalls += 1;
    return dados;
  });

  t.mock.method(db, 'getPool', async () => ({
    request: () => {
      const params = {};
      return {
        input(name, _type, value) {
          params[name] = value;
          return this;
        },
        async query(statement) {
          assert.match(statement, /K\.ANO IN \(@twoYearsBack, @prevYear, @year\)/);
          assert.equal(params.twoYearsBack, params.year - 2);
          const scopedPlants = [
            { plantId: 1, name: 'Ilha Solteira', acronym: 'ILS', nrUgsOns: 2, powerOns: 340 },
            { plantId: 2, name: 'Jupiá', acronym: 'JUP', nrUgsOns: 1, powerOns: 110 }
          ].filter((p) => !params.plantIds || JSON.parse(params.plantIds).includes(p.plantId));
          const onsRows = scopedPlants.flatMap((p) => [2021, 2022, 2023, 2024, 2025].map((ano) => ({
            plantId: p.plantId,
            ano,
            hdp: p.nrUgsOns * 300,
            hdf: p.nrUgsOns * 24,
            hp: p.nrUgsOns * 8760
          })));
          const kpis = scopedPlants.flatMap(({ plantId }) => [
            { plantId, ano: 2025, idv: plantId === 1 ? 0.92 : 0.97 },
            { plantId, ano: 2026, idv: 0.6 }
          ]);
          return {
            recordsets: [
              scopedPlants,
              kpis,
              [],
              onsRows
            ]
          };
        }
      };
    }
  }));

  const res2026 = await getPlanningCascade({ year: 2026, plantIds: [1] });
  assert.equal(fidCalls, 1);
  assert.equal(res2026.references.twoYearsBackDecIdPct, null);
  assert.equal(res2026.totalPlannedHours, 48);
  assert.deepEqual(res2026.goals.map((g) => g.hours), [48, 96, 144]);
  assert.deepEqual(res2026.leavingYears.map((l) => l.year), [2021, 2022, 2023, 2024, 2025]);
  assert.equal(res2026.leavingYears[0].isCurrent, true);
  assert.equal(res2026.leavingYears[1].isCurrent, false);
  assert.equal(res2026.leavingYears[4].exitYear, 2030);

  // 2. Ano 2027 (CTG consolidado): deve usar exatamente as metas calculadas de Desempenho - Forecast
  const res2027 = await getPlanningCascade({ year: 2027 });
  assert.equal(fidCalls, 2);
  assert.equal(res2027.references.twoYearsBackDecYear, 2025);
  assert.equal(res2027.references.twoYearsBackDecIdPct, 93.22);
  assert.equal(res2027.references.twoYearsBackDecProjected, false);

  const expectedPlants2027 = dados.usinas.map((u) => evaluateAvailabilityTargets(dados, {
    codCeg: u.cod_ceg,
    year: 2027,
    chartEndYear: 2027,
    hdfMode: 'scenario_only',
    aplicarExpurgosOfficial: true
  }));
  const expectedCtg2027 = consolidateAvailabilityTargets(expectedPlants2027);
  assert.deepEqual(
    res2027.goals.map((g) => g.idPct),
    expectedCtg2027.targets.map((target) => target.monthly[11] * 100)
  );
  assert.equal(res2027.totalPlannedHours, 540);
  assert.deepEqual(res2027.goals.map((g) => g.hours), [540, 636, 732]);
  const { buildCascadeBars } = await import('../public/js/planning-cascade.mjs');
  const { bars } = buildCascadeBars(res2027);
  assert.equal(bars.filter((bar) => bar.kind === 'group').at(-1).top, 540);
  assert.equal(bars.some((bar) => bar.kind === 'planned_total'), false);
  assert.equal(bars.filter((bar) => bar.kind === 'group').at(-1).top, bars.find((bar) => bar.goalKey === '120').value);
  assert.deepEqual(bars.filter((bar) => bar.kind === 'goal_delta').map((bar) => bar.value), [96, 96]);

  // 3. Ano 2028 (usina única): janela de 4 anos anteriores inclui 2027 projetado
  const res2028Ils = await getPlanningCascade({ year: 2028, plantIds: [1] });
  const { projetarPlanoOficial } = await import('../public/js/fid-engine.mjs');
  const expectedDec2026 = projetarPlanoOficial(dados, 'UHE.ILS.001', 2).resultados.at(-1).id_verificado;
  assert.equal(res2028Ils.references.twoYearsBackDecYear, 2026);
  assert.equal(res2028Ils.references.twoYearsBackDecIdPct, Math.round(expectedDec2026 * 10000) / 100);
  assert.equal(res2028Ils.references.twoYearsBackDecProjected, true);
  const expectedIls2028 = evaluateAvailabilityTargets(dados, {
    codCeg: 'UHE.ILS.001',
    year: 2028,
    chartEndYear: 2028,
    hdfMode: 'scenario_only',
    aplicarExpurgosOfficial: true
  });
  assert.deepEqual(
    res2028Ils.goals.map((g) => g.idPct),
    expectedIls2028.targets.map((target) => target.monthly[11] * 100)
  );
  assert.equal(res2028Ils.totalPlannedHours, 300);
  assert.deepEqual(res2028Ils.goals.map((g) => g.hours), [300, 348, 396]);
  // 2028: anos saindo devem incluir 2023..2027 (incluindo 2027 projetado = 360h em ILS)
  assert.deepEqual(res2028Ils.leavingYears.map((l) => l.year), [2023, 2024, 2025, 2026, 2027]);
  assert.equal(res2028Ils.leavingYears.find((l) => l.year === 2027).hours, 360);

  const range = await getPlanningCascade({ year: 2027, endYear: 2028, plantIds: [1] });
  assert.equal(range.totalPlannedHours, 660);
  assert.deepEqual(range.goals.map((g) => g.hours), [360, 408, 456]);
});

test('Cascata exibe dezembro do ano-2 após os dois cards de referência', async () => {
  const { createPlanningCascadeController } = await import('../public/js/planning-cascade.mjs');
  const badgesEl = {};
  const controller = createPlanningCascadeController({ badgesEl });
  controller.render({
    year: 2028,
    references: {
      onsRefPct: 94.76,
      prevDecYear: 2027,
      prevDecIdPct: 98.22,
      twoYearsBackDecYear: 2026,
      twoYearsBackDecIdPct: 98.05,
      twoYearsBackDecProjected: true
    }
  });
  assert.deepEqual([...badgesEl.innerHTML.matchAll(/cascade-ref-label">([^<]+)</g)].map((match) => match[1]),
    ['ONS Ref.', 'Dez/27', 'Dez/26']);
  assert.match(badgesEl.innerHTML, /dezembro de 2026 · projeção do Plano Oficial/);
  assert.match(badgesEl.innerHTML, />98,05%</);
});

test('computeGoalCallouts posiciona badges das metas acima dos rótulos sem sobreposição', async () => {
  const { buildCascadeBars, computeGoalCallouts } = await import('../public/js/planning-cascade.mjs');
  const { bars } = buildCascadeBars({
    year: 2027,
    endYear: 2027,
    groups: [
      { label: 'Trash racks', hours: 7822.0, hdp: 7822.0, hdf: 0, eventCount: 4 },
      { label: 'HDF', hours: 3093.7, hdp: 0, hdf: 3093.7, eventCount: 2, isForced: true }
    ],
    totalPlannedHours: 10915.7,
    totalPlannedHdp: 7822.0,
    totalPlannedHdf: 3093.7,
    references: { onsRefPct: 91.08, prevDecYear: 2026, prevDecIdPct: 93.07, targetDecIdPct: 92.65 },
    goals: [
      { key: '120', label: 'Goal 120%', idPct: 92.0, hours: 10758.9 },
      { key: '100', label: 'Goal 100%', idPct: 91.92, hours: 11249.7 },
      { key: '80', label: 'Goal 80%', idPct: 91.86, hours: 11617.9 }
    ],
    leaving: { year: 2022, hours: 4453.9, hdp: 4000, hdf: 453.9 }
  });

  const maxTop = bars.reduce((max, b) => Math.max(max, b.top), 0);
  const { callouts, yMax } = computeGoalCallouts(bars, maxTop);

  assert.equal(callouts.length, 3);
  assert.ok(callouts[0].badgeY > maxTop);
  assert.ok(callouts[1].badgeY > callouts[0].badgeY);
  assert.ok(callouts[2].badgeY > callouts[1].badgeY);
  assert.ok(yMax > callouts[2].badgeY);
  for (const c of callouts) {
    assert.equal(c.badgeIdx, Math.max(0, c.idx - 1));
    assert.ok(c.stemBottomY > c.bar.top);
    assert.ok(c.badgeY > c.stemBottomY);
  }
});

test('buildCascadeBars renderiza 5 barras cinzas quando leavingYears está presente', async () => {
  const { buildCascadeBars } = await import('../public/js/planning-cascade.mjs');
  const { bars } = buildCascadeBars({
    year: 2026,
    endYear: 2026,
    groups: [{ label: 'EMS', hours: 500, hdp: 500, hdf: 0, eventCount: 2 }],
    totalPlannedHours: 500,
    totalPlannedHdp: 500,
    totalPlannedHdf: 0,
    goals: [],
    leaving: { year: 2021, hours: 6155.5, hdp: 5000, hdf: 1155.5 },
    leavingYears: [
      { year: 2021, exitYear: 2026, isCurrent: true, hours: 6155.5, hdp: 5000, hdf: 1155.5 },
      { year: 2022, exitYear: 2027, isCurrent: false, hours: 4100.0, hdp: 3500, hdf: 600 },
      { year: 2023, exitYear: 2028, isCurrent: false, hours: 5200.0, hdp: 4500, hdf: 700 },
      { year: 2024, exitYear: 2029, isCurrent: false, hours: 3800.0, hdp: 3200, hdf: 600 },
      { year: 2025, exitYear: 2030, isCurrent: false, hours: 4900.0, hdp: 4100, hdf: 800 }
    ]
  });

  const grayBars = bars.filter((b) => b.kind === 'leaving' || b.kind === 'leaving_future');
  assert.equal(grayBars.length, 5);
  assert.deepEqual(
    grayBars.map((b) => b.name),
    ['2021 (Saindo)', '2022', '2023', '2024', '2025']
  );
  assert.equal(grayBars[0].kind, 'leaving');
  assert.equal(grayBars[1].kind, 'leaving_future');
  assert.equal(grayBars[4].value, 4900.0);
});
