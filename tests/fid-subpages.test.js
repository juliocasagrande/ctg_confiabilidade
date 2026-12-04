const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');

const enginePromise = import('../public/js/fid-engine.mjs');
const modelPromise = import('../public/js/fid-scenario-model.mjs');
const ganttDragPromise = import('../public/js/gantt-drag.mjs');
const chartTooltipPromise = import('../public/js/chart-tooltip.mjs');

async function buildFixtureDados() {
  const { moverMes, horasMes } = await enginePromise;
  const base = '2026-12';
  const ceg = 'UHE.TEST.001';
  const mensal = Array.from({ length: 60 }, (_, i) => {
    const mes = moverMes(base, i - 59);
    const hp = horasMes(mes);
    return {
      cod_ceg: ceg,
      mes,
      mes_valido: true,
      numerador_teifa: 100 * 1.5,
      denominador_teifa: 100 * (hp - 10),
      numerador_teip: 100 * 10,
      denominador_teip: 100 * hp
    };
  });

  return {
    mes_base: base,
    usinas: [{
      cod_ceg: ceg,
      plantId: 10,
      usina: 'UHE Teste',
      sigla: 'TST',
      id_referencia: 0.95
    }],
    ugs: [
      { cod_ceg: ceg, plantId: 10, unitId: 101, unitName: 'UG01', ug: 1, potencia_mw: 100 },
      { cod_ceg: ceg, plantId: 10, unitId: 102, unitName: 'UG02', ug: 2, potencia_mw: 100 }
    ],
    horas: [
      { cod_ceg: ceg, data: `${base}-01`, ug: 1, potencia_ug_mw: 100 },
      { cod_ceg: ceg, data: `${base}-01`, ug: 2, potencia_ug_mw: 100 }
    ],
    mensal,
    classificacoes_ons: [
      { codigo: 'GUM', nome: 'Gerador', aplica_uhe: true, expurgo_integral: false, destino_expurgo: '' },
      { codigo: 'GIS', nome: 'Determinação ONS', aplica_uhe: true, expurgo_integral: true, destino_expurgo: 'HRD' }
    ],
    tipos_manutencao: [
      { id: 1, code: 'MPP1', name: 'Manutenção Preventiva 1' },
      { id: 2, code: 'MOD', name: 'Modernização' }
    ],
    manutencoes_mensal: [
      {
        cod_ceg: ceg,
        mes: '2027-03',
        ug: 1,
        hdp_programado: 120,
        hrd_expurgado: 24,
        hdce_expurgado: 0,
        tem_mod: false,
        tem_mpp: true,
        tipos_manut: 'MPP1'
      },
      {
        cod_ceg: ceg,
        mes: '2027-06',
        ug: 2,
        hdp_programado: 72,
        hrd_expurgado: 0,
        hdce_expurgado: 0,
        tem_mod: true,
        tem_mpp: false,
        tipos_manut: 'MOD'
      }
    ],
    manutencoes_eventos: [
      {
        id_evento: 501,
        cod_ceg: ceg,
        numero_ug: 1,
        ug_str: 'UG01',
        tipo_manut: 'MPP1',
        classificador: 'GUM',
        estagio: 'Planejado',
        data_inicio: '2027-03-01',
        data_fim: '2027-03-06',
        retorno_diario: false,
        horas_brutas: 144,
        expurgo_horas: 24,
        destino_expurgo: 'HRD',
        descricao_breve: 'MPP1 Oficial UG01',
        ativa_no_plano: true
      },
      {
        id_evento: 502,
        cod_ceg: ceg,
        numero_ug: 2,
        ug_str: 'UG02',
        tipo_manut: 'MOD',
        classificador: 'GUM',
        estagio: 'Programado',
        data_inicio: '2027-06-10',
        data_fim: '2027-06-12',
        retorno_diario: false,
        horas_brutas: 72,
        expurgo_horas: 0,
        destino_expurgo: 'HRD',
        descricao_breve: 'MOD Oficial UG02',
        ativa_no_plano: true
      }
    ]
  };
}

test('evaluateScenarioProjection matches motor projetar + construirEdicoesPlano across official, simulated, and manual edits', async () => {
  const { projetar, construirEdicoesPlano } = await enginePromise;
  const { normalizeScenario, evaluateScenarioProjection } = await modelPromise;
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';

  const rawScenario = {
    id: 42,
    nome: 'Cenário Base + Estresse',
    plantId: 10,
    cod_ceg: ceg,
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: {
      cod_ceg: ceg,
      idRefPct: 95,
      incluirPlano: true,
      aplicarExpurgos: true,
      periodosReferencia: [{ inicio: '2027-07', idRefPct: 96 }],
      edicoesManuais: { '2027-08|2': { HDF: 12 } }
    },
    eventos: [
      {
        ug: '2',
        tipo_codigo: 'HDF',
        campo_impacto: 'HDF',
        inicio: '2027-04-01',
        termino: '2027-04-02',
        horas_brutas: 48,
        expurgo_horas: 0,
        classificacao: 'GUM',
        descricao: 'Estresse forçado'
      }
    ]
  };

  const scenario = normalizeScenario(rawScenario, dados);
  const evalRes = evaluateScenarioProjection(dados, scenario);

  const expectedPlan = construirEdicoesPlano(dados, ceg, 12, { aplicarExpurgos: true });
  expectedPlan['2027-04|2'] = { HDF: 48 };
  expectedPlan['2027-08|2'] = { HDF: 12 };
  const expectedProj = projetar(dados, ceg, 12, expectedPlan, 0.95, undefined, [{ inicio: '2027-07', idRefPct: 96 }]);

  assert.deepEqual(evalRes.resultados, expectedProj.resultados);
  assert.deepEqual(evalRes.margem, expectedProj.margem_final);
  assert.equal(evalRes.totals.HDF, 60);
});

test('copy-on-write official override removes original official hours and applies scenario replacement', async () => {
  const { normalizeScenario, evaluateScenarioProjection, listScenarioVisibleMaintenances } = await modelPromise;
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';

  const rawScenario = {
    id: 43,
    nome: 'Reprogramação MPP1 no Cenário',
    plantId: 10,
    cod_ceg: ceg,
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: {
      cod_ceg: ceg,
      idRefPct: 95,
      incluirPlano: true,
      aplicarExpurgos: true,
      oficialExclusoes: [501]
    },
    eventos: [
      {
        ug: '1',
        tipo_codigo: 'MPP1',
        campo_impacto: 'HDP',
        inicio: '2027-09-01',
        termino: '2027-09-04',
        horas_brutas: 96,
        expurgo_horas: 0,
        classificacao: 'GUM',
        descricao: 'MPP1 movida para Setembro'
      }
    ]
  };

  const scenario = normalizeScenario(rawScenario, dados);
  const evalRes = evaluateScenarioProjection(dados, scenario);

  // Evento oficial 501 (março/2027) foi excluído; apenas evento 502 (junho/2027) + evento simulado (setembro/2027) contam
  assert.equal(evalRes.byMonthHours.get('2027-03').HDP, 0);
  assert.equal(evalRes.byMonthHours.get('2027-03').HRD, 0);
  assert.equal(evalRes.byMonthHours.get('2027-06').HDP, 72);
  assert.equal(evalRes.byMonthHours.get('2027-09').HDP, 96);

  const list = listScenarioVisibleMaintenances(dados, scenario, { includeOfficial: true });
  assert.equal(list.length, 2);
  assert.equal(list.some((item) => item.officialId === 501), false);
  assert.equal(list.some((item) => item.officialId === 502 && item.origin === 'official'), true);
  assert.equal(list.some((item) => item.origin === 'simulated' && item.data_inicio === '2027-09-01'), true);
});

test('incluirPlano=false and aplicarExpurgos=false modes and ALL-UG events compute accurately', async () => {
  const { normalizeScenario, evaluateScenarioProjection, listScenarioVisibleMaintenances } = await modelPromise;
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';

  const scenario = normalizeScenario({
    id: 44,
    nome: 'Somente Simulado Sem Expurgo',
    plantId: 10,
    cod_ceg: ceg,
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: {
      incluirPlano: false,
      aplicarExpurgos: false
    },
    eventos: [
      {
        ug: 'ALL',
        tipo_codigo: 'MOD',
        campo_impacto: 'HDP',
        inicio: '2027-05-01',
        termino: '2027-05-02',
        horas_brutas: 48,
        expurgada: true,
        expurgo_horas: 24,
        classificacao: 'GIS',
        descricao: 'Parada geral'
      }
    ]
  }, dados);

  const evalRes = evaluateScenarioProjection(dados, scenario);
  // 2 UGs * 48h = 96h HDP (expurgo ignorado porque aplicarExpurgos=false); plano oficial ignorado
  assert.equal(evalRes.totals.HDP, 96);
  assert.equal(evalRes.totals.HRD, 0);
  const visible = listScenarioVisibleMaintenances(dados, scenario);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].ug, 'ALL');
});

test('buildOfficialBaselineScenario, sliceScenarioMetrics, and buildScenarioSavePayload round-trip', async () => {
  const {
    buildOfficialBaselineScenario,
    evaluateScenarioProjection,
    sliceScenarioMetrics,
    normalizeScenario,
    buildScenarioSavePayload
  } = await modelPromise;
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';

  const baseline = buildOfficialBaselineScenario(dados, ceg, 12);
  assert.equal(baseline.isOfficialBaseline, true);
  const evalBase = evaluateScenarioProjection(dados, baseline);
  const sliced = sliceScenarioMetrics(evalBase, '2027-01', '2027-06');
  assert.equal(sliced.rows.length, 6);
  assert.equal(sliced.lastRes.mes, '2027-06');
  assert.equal(sliced.totals.HDP, 192); // 120 (Mar) + 72 (Jun)
  assert.equal(sliced.totals.HRD, 24);

  const custom = normalizeScenario({
    id: 77,
    nome: 'Round-trip',
    plantId: 10,
    cod_ceg: ceg,
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: { oficialExclusoes: [502, 501, 501] },
    eventos: [{
      ug: '1',
      tipo_codigo: 'MPP1',
      campo_impacto: 'HDP',
      inicio: '2027-10-01',
      termino: '2027-10-02',
      classificacao: 'GUM',
      descricao: 'Teste'
    }]
  }, dados);

  const payload = buildScenarioSavePayload(custom, dados);
  const parsed = parseScenarioPayload(payload);
  assert.deepEqual(JSON.parse(parsed.edicoesJson).oficialExclusoes, [501, 502]);
  assert.equal(parsed.eventos.length, 1);
  assert.equal(parsed.eventos[0].horasBrutas, 48);
});

test('parseScenarioPayload validates and deduplicates config.oficialExclusoes', () => {
  const base = {
    nome: 'Teste Exclusões',
    plantId: 10,
    mes_base: '2026-12',
    horizonte_meses: 24,
    id_referencia: 0.95
  };

  const valid = parseScenarioPayload({
    ...base,
    config: { oficialExclusoes: [30, 10, 30, 20] }
  });
  assert.deepEqual(JSON.parse(valid.edicoesJson).oficialExclusoes, [10, 20, 30]);

  for (const bad of ['not-array', {}, [0], [-5], [1.5], ['abc'], [null], [true], [2147483648]]) {
    assert.throws(
      () => parseScenarioPayload({ ...base, config: { oficialExclusoes: bad } }),
      { statusCode: 400 }
    );
  }
});

test('authorizationService maps new FID subpages to PLANEJAMENTO and enforces access', async () => {
  const authPath = path.resolve(__dirname, '../backend/services/authorizationService.js');
  const mod = { exports: {} };
  let granted = [];
  vm.runInNewContext(fs.readFileSync(authPath, 'utf8'), {
    module: mod,
    exports: mod.exports,
    require(specifier) {
      if (specifier.includes('authorizationRepository')) {
        return {
          listUserPermissions: async () => granted,
          getRecordPlant: async () => 10
        };
      }
      return require(specifier);
    }
  });
  const { PAGE_APPLICATIONS, authorizePage } = mod.exports;

  assert.equal(PAGE_APPLICATIONS['/fid-compare.html'], 'PLANEJAMENTO');
  assert.equal(PAGE_APPLICATIONS['/fid-scenario-planning.html'], 'PLANEJAMENTO');
  assert.equal(PAGE_APPLICATIONS['/fid-plan-simulator.html'], 'PLANEJAMENTO');

  granted = [];
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-compare.html'),
    { statusCode: 403 }
  );
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-scenario-planning.html'),
    { statusCode: 403 }
  );
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-plan-simulator.html'),
    { statusCode: 403 }
  );

  granted = [{ application: 'PLANEJAMENTO', permission: 'VISUALIZAR', module: 'GERAL', plantId: 10 }];
  await authorizePage({ id: 42, admin: false }, '/fid-compare.html');
  await authorizePage({ id: 42, admin: false }, '/fid-scenario-planning.html');
  await authorizePage({ id: 42, admin: false }, '/fid-plan-simulator.html');
  await authorizePage({ id: 1, admin: true }, '/fid-compare.html');
  await authorizePage({ id: 1, admin: true }, '/fid-scenario-planning.html');
  await authorizePage({ id: 1, admin: true }, '/fid-plan-simulator.html');
});

test('HTML subpages and updated sidebars comply with CSP and reference only existing local icons', () => {
  const iconsDir = path.resolve(__dirname, '../public/assets/icons');
  const existingIcons = new Set(
    fs.readdirSync(iconsDir)
      .filter((name) => name.endsWith('.svg'))
      .map((name) => name.replace(/\.svg$/i, ''))
  );

  const htmlPages = [
    'fid-compare.html',
    'fid-scenario-planning.html',
    'fid-plan-simulator.html',
    'fid-simulator.html',
    'index.html',
    'planning.html',
    'availability.html',
    'forced-outages.html',
    'forecast.html',
    'id-ref-projection.html'
  ];

  for (const page of htmlPages) {
    const html = fs.readFileSync(path.resolve(__dirname, '../public', page), 'utf8');
    // Sem scripts inline (CSP script-src 'self')
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
      .filter((m) => !/\bsrc\s*=/.test(m[1]) && m[2].trim().length > 0);
    assert.equal(inlineScripts.length, 0, `${page} não deve conter scripts inline`);

    // Sem event handlers inline
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${page} não deve conter atributos on*=`);

    // Todos os ícones referenciados devem existir em public/assets/icons/
    for (const match of html.matchAll(/data-local-icon="([^"]+)"/g)) {
      assert.equal(
        existingIcons.has(match[1]),
        true,
        `${page} referencia ícone inexistente: ${match[1]}`
      );
    }

    // Submenu links presentes em todas as páginas com sidebar principal
    assert.equal(html.includes('/fid-compare.html'), true, `${page} deve linkar /fid-compare.html`);
    assert.equal(html.includes('/fid-scenario-planning.html'), true, `${page} deve linkar /fid-scenario-planning.html`);
    assert.equal(html.includes('/fid-plan-simulator.html'), true, `${page} deve linkar /fid-plan-simulator.html`);
  }

  const planningHtml = fs.readFileSync(path.resolve(__dirname, '../public/planning.html'), 'utf8');
  const scenarioPlanningHtml = fs.readFileSync(path.resolve(__dirname, '../public/fid-scenario-planning.html'), 'utf8');
  assert.equal(planningHtml.includes('id="gantt-reschedule-dialog"'), true);
  assert.equal(scenarioPlanningHtml.includes('id="modal-sp-reschedule"'), true);
});

test('gantt-drag helpers compute date shifts, resize clamping, pixel mapping, and bar geometry', async () => {
  const {
    shiftIsoDate,
    computeDraggedPeriod,
    pixelsToDeltaDays,
    computeBarGeometry,
    daysInCalendarYear
  } = await ganttDragPromise;

  assert.equal(daysInCalendarYear(2027), 365);
  assert.equal(daysInCalendarYear(2028), 366);
  assert.equal(shiftIsoDate('2028-02-28', 2), '2028-03-01');
  assert.equal(shiftIsoDate('2027-01-02', -5), '2026-12-28');

  const moved = computeDraggedPeriod({ origStart: '2027-03-10', origEnd: '2027-03-15', mode: 'move', deltaDays: 7 });
  assert.deepEqual(moved, {
    start: '2027-03-17',
    end: '2027-03-22',
    deltaDays: 7,
    durationDays: 6,
    changed: true
  });

  const resizedStart = computeDraggedPeriod({ origStart: '2027-03-10', origEnd: '2027-03-15', mode: 'resize-start', deltaDays: 20 });
  assert.equal(resizedStart.start, '2027-03-15');
  assert.equal(resizedStart.end, '2027-03-15');
  assert.equal(resizedStart.durationDays, 1);
  assert.equal(resizedStart.changed, true);

  const resizedEnd = computeDraggedPeriod({ origStart: '2027-03-10', origEnd: '2027-03-15', mode: 'resize-end', deltaDays: -20 });
  assert.equal(resizedEnd.start, '2027-03-10');
  assert.equal(resizedEnd.end, '2027-03-10');
  assert.equal(resizedEnd.durationDays, 1);
  assert.equal(resizedEnd.changed, true);

  const unchanged = computeDraggedPeriod({ origStart: '2027-03-10', origEnd: '2027-03-15', mode: 'move', deltaDays: 0 });
  assert.equal(unchanged.changed, false);

  assert.equal(pixelsToDeltaDays(73, 730, 2027), 37);
  assert.equal(pixelsToDeltaDays(-36.5, 730, 2027), -18);

  const geo = computeBarGeometry('2027-01-01', '2027-01-10', 2027);
  assert.equal(geo.leftPct, 0);
  assert.ok(Math.abs(geo.widthPct - (10 / 365) * 100) < 1e-9);
});

test('Gantt spans calendar years and keeps lane geometry, month boundaries and drag scale aligned', async () => {
  const { computeBarGeometry, assignGanttLanes, pixelsToDeltaDays } = await ganttDragPromise;
  const { ganttCalendar } = await import('../public/js/gantt-controls.mjs');
  const event = { start: '2027-12-28', end: '2028-01-03' };
  const geometry = computeBarGeometry(event.start, event.end, 2027, 2028);
  assert.equal(geometry.leftPct, (361 / 731) * 100);
  assert.equal(geometry.widthPct, (7 / 731) * 100);
  const position = assignGanttLanes([event], 2027, { endYear: 2028 }).get(event);
  assert.equal(position.leftPct, geometry.leftPct);
  assert.equal(position.widthPct, geometry.widthPct);
  assert.equal(pixelsToDeltaDays(30, 1462, 2027, 2028), 15);
  assert.deepEqual(computeBarGeometry('2026-12-31', '2029-01-01', 2027, 2028), { leftPct: 0, widthPct: 100 });

  const calendar = ganttCalendar(2027, 2028, '2028-01-01');
  assert.equal(calendar.monthLabels.match(/<span>/g).length, 24);
  assert.match(calendar.monthLabels, /Jan 2028/);
  assert.match(calendar.style, /31fr 29fr 31fr/);
  assert.ok(calendar.todayLine.includes(`--today:${(365 / 731) * 100}%`));
  assert.equal(calendar.yearLabels, '<span>2027</span><span>2028</span>');
  assert.match(calendar.style, /--gantt-year-columns:minmax\(0, 365fr\) minmax\(0, 366fr\)/);
});

test('Gantt search combines terms across fields and ignores case and accents', async () => {
  const { maintenanceSearch } = await import('../public/js/gantt-controls.mjs');
  const matches = maintenanceSearch('  paRADA   ilha  ug-01 ');
  assert.equal(matches(['Ilha Solteira', 'UG-01', 'Parada programada']), true);
  assert.equal(matches(['Ilha Solteira', 'UG-02', 'Parada programada']), false);
  assert.equal(maintenanceSearch('correcao')(['Correção programada']), true);
  assert.equal(maintenanceSearch(' '), null);
});

test('assignGanttLanes separates overlapping bars vertically within fixed 52px row height', async () => {
  const { assignGanttLanes } = await ganttDragPromise;

  const single = [{ start: '2027-02-01', end: '2027-02-10' }];
  const singleMap = assignGanttLanes(single, 2027);
  assert.deepEqual(
    { top: singleMap.get(single[0]).top, height: singleMap.get(single[0]).height, clusterLanes: singleMap.get(single[0]).clusterLanes },
    { top: 17, height: 18, clusterLanes: 1 }
  );

  // Duas sobrepostas em novembro + uma isolada em fevereiro (cluster isolado preserva altura cheia!)
  const aLong = { id: 'long', data_inicio: '2027-11-01', data_fim: '2027-11-25' };
  const bShort = { id: 'short', data_inicio: '2027-11-10', data_fim: '2027-11-10' };
  const cIsolated = { id: 'iso', data_inicio: '2027-02-05', data_fim: '2027-02-12' };
  const twoMap = assignGanttLanes([aLong, bShort, cIsolated], 2027);

  const pLong = twoMap.get(aLong);
  const pShort = twoMap.get(bShort);
  const pIso = twoMap.get(cIsolated);
  assert.equal(pLong.clusterLanes, 2);
  assert.equal(pShort.clusterLanes, 2);
  assert.notEqual(pLong.top, pShort.top);
  assert.ok(pLong.top >= 0 && pShort.top + pShort.height <= 52);
  assert.equal(pIso.clusterLanes, 1);
  assert.equal(pIso.top, 17);
  assert.equal(pIso.height, 18);

  // Três barras simultâneas continuam cabendo em 52px
  const t1 = { start: '2027-05-01', end: '2027-05-20' };
  const t2 = { start: '2027-05-05', end: '2027-05-12' };
  const t3 = { start: '2027-05-08', end: '2027-05-09' };
  const threeMap = assignGanttLanes([t1, t2, t3], 2027);
  const tops = new Set([threeMap.get(t1).top, threeMap.get(t2).top, threeMap.get(t3).top]);
  assert.equal(tops.size, 3);
  for (const item of [t1, t2, t3]) {
    const pos = threeMap.get(item);
    assert.ok(pos.top >= 0 && pos.top + pos.height <= 52);
  }
});

test('chart-tooltip helpers render escaped structured cards, sorted axis rows, and totals', async () => {
  const { renderTooltipCard, buildAxisTooltipFormatter, buildItemTooltipFormatter } = await chartTooltipPromise;

  const card = renderTooltipCard({
    title: '<Jupiá>',
    subtitle: 'Projeção 60m',
    badge: 'FID',
    accentColor: '#0066b3',
    rows: [{ label: 'Cenário A', value: '95,12%', color: '#00a859', delta: '+0,50', deltaTone: 'pos' }],
    summary: { label: 'Total', value: '100 h' },
    note: 'Observação <segura>',
    isDark: false
  });
  assert.equal(card.includes('&lt;Jupiá&gt;'), true);
  assert.equal(card.includes('&lt;segura&gt;'), true);
  assert.equal(card.includes('95,12%'), true);
  assert.equal(card.includes('100 h'), true);

  const axisFmt = buildAxisTooltipFormatter({
    formatTitle: (m) => `Mês ${m}`,
    formatValue: (v) => `${v} h`,
    sortDesc: true,
    showTotal: true
  });
  const axisHtml = axisFmt([
    { axisValue: '2027-01', seriesName: 'Série B', value: 10, color: '#111' },
    { axisValue: '2027-01', seriesName: 'Série A', value: 30, color: '#222' }
  ]);
  assert.ok(axisHtml.indexOf('Série A') < axisHtml.indexOf('Série B'));
  assert.equal(axisHtml.includes('40 h'), true);

  const itemFmt = buildItemTooltipFormatter({ valueLabel: 'Qtd', formatValue: (pt) => `${pt.value}` });
  const itemHtml = itemFmt({ name: 'Turbina', value: 5, percent: 25, color: '#005bac' });
  assert.equal(itemHtml.includes('Turbina'), true);
  assert.equal(itemHtml.includes('25,0%'), true);
});

test('planning.js enables Gantt drag for all editable bars including Executado and syncs cache-busters', () => {
  const planningJs = fs.readFileSync(path.resolve(__dirname, '../public/js/planning.js'), 'utf8');
  const planningHtml = fs.readFileSync(path.resolve(__dirname, '../public/planning.html'), 'utf8');
  const scenarioJs = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-scenario-planning.js'), 'utf8');
  const scenarioHtml = fs.readFileSync(path.resolve(__dirname, '../public/fid-scenario-planning.html'), 'utf8');
  const ganttDragJs = fs.readFileSync(path.resolve(__dirname, '../public/js/gantt-drag.mjs'), 'utf8');

  const dragVersion = planningJs.match(/\.\/gantt-drag\.mjs\?v=([\d-]+)/)?.[1];
  assert.ok(dragVersion);
  assert.ok(scenarioJs.includes(`./gantt-drag.mjs?v=${dragVersion}`));
  assert.equal(planningJs.includes('attachGanttDrag('), true);
  assert.equal(planningJs.includes("const canEdit = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId);"), true);
  assert.equal(planningJs.includes('const canDrag = canEdit;'), true);
  assert.equal(/canDrag\s*=[^\n]*!==\s*'executado'/.test(planningJs), false);
  assert.equal(planningJs.includes('#gantt-reschedule-executed-notice'), true);

  assert.equal(planningHtml.includes('id="gantt-reschedule-executed-notice"'), true);
  const planningCssVersion = planningHtml.match(/\/css\/planning\.css\?v=([\d-]+)/)?.[1];
  assert.ok(planningCssVersion);
  assert.ok(scenarioHtml.includes(`/css/planning.css?v=${planningCssVersion}`));
  assert.match(planningHtml, /\/js\/planning\.js\?v=[\d-]+/);
  assert.match(scenarioHtml, /\/js\/fid-scenario-planning\.js\?v=[\d-]+/);

  assert.equal(ganttDragJs.includes("root.addEventListener('dragstart'"), true);
  assert.equal(ganttDragJs.includes('is-gantt-dragging'), true);
  assert.equal(ganttDragJs.includes('allowResizeStart'), true);
  assert.equal(ganttDragJs.includes('allowResizeEnd'), true);
  assert.equal(ganttDragJs.includes('setPointerCapture'), true);
});

test('flowTooltipChrome desabilita transition blur e retorna coordenadas relativas ao container sem duplo offset', async () => {
  const { flowTooltipChrome } = await import('../public/js/fid-flow-tooltip.mjs');
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = { innerWidth: 1600, innerHeight: 900 };
  global.document = { documentElement: { clientWidth: 1580, clientHeight: 880 } };
  try {
    const chartDom = {
      getBoundingClientRect: () => ({ left: 280.4, top: 120.7 })
    };
    const cfg = flowTooltipChrome({ mob: false, chartDom });
    assert.equal(cfg.transitionDuration, 0);
    assert.equal(cfg.appendToBody, true);
    const [x, y] = cfg.position([200, 150], null, null, null, { contentSize: [460, 320] });
    // Quando ECharts soma box.left / box.top internamente, posição final no viewport deve ser próxima ao ponteiro e em pixel inteiro
    const finalLeft = chartDom.getBoundingClientRect().left + x;
    const finalTop = chartDom.getBoundingClientRect().top + y;
    assert.equal(Number.isInteger(finalLeft), true);
    assert.equal(Number.isInteger(finalTop), true);
    assert.equal(finalLeft, Math.round(280.4 + 200 + 12));
    assert.ok(finalTop >= 10 && finalTop <= 880 - 320 - 10);

    const realDom = { offsetWidth: 490, offsetHeight: 380 };
    const [rx, ry] = cfg.position([1250, 720], null, realDom, null, { contentSize: [460, 320] });
    const rightLeft = chartDom.getBoundingClientRect().left + rx;
    const bottomTop = chartDom.getBoundingClientRect().top + ry;
    assert.ok(rightLeft >= 10 && rightLeft + 490 <= 1580 - 10);
    assert.ok(bottomTop >= 10 && bottomTop + 380 <= 880 - 10);

    const [lx, ty] = cfg.position([5, 5], null, realDom, null, { contentSize: [490, 380] });
    const clampedLeft = chartDom.getBoundingClientRect().left + lx;
    const clampedTop = chartDom.getBoundingClientRect().top + ty;
    assert.ok(clampedLeft >= 10);
    assert.ok(clampedTop >= 10);
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('fid-scenario-planning.js recalculates gross hours on period or retorno_diario changes and clears stale hours on invalid dates', () => {
  const scenarioJs = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-scenario-planning.js'), 'utf8');
  assert.equal(scenarioJs.includes('function updateModalEventDuration()'), true);
  assert.equal(scenarioJs.includes("if (hoursInput) hoursInput.value = '';"), true);
  assert.equal(
    scenarioJs.includes("if (fieldName === 'data_inicio' || fieldName === 'data_fim' || fieldName === 'retorno_diario') {\n      updateModalEventDuration();\n    }")
    || scenarioJs.includes("if (fieldName === 'data_inicio' || fieldName === 'data_fim' || fieldName === 'retorno_diario') {\r\n      updateModalEventDuration();\r\n    }"),
    true
  );
  assert.equal(scenarioJs.includes("eventForm?.addEventListener('input', handleEventFormChange);"), true);
  assert.equal(scenarioJs.includes("eventForm?.addEventListener('change', handleEventFormChange);"), true);
});

test('buildScenarioMergedEditions e buildFilteredOfficialEditions preservam HDP/HRD sobre HDF independentemente da ordem', async () => {
  const { normalizeScenario, buildScenarioMergedEditions, buildFilteredOfficialEditions } = await modelPromise;
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';
  const hpDec = 744;

  // HDF listado antes de HDP (744h) e HRD (744h) no mesmo mês não pode roubar horas de HDP nem de HRD
  const scenario = normalizeScenario({
    id: 95,
    nome: 'Ordem HDF antes HDP/HRD',
    plantId: 10,
    cod_ceg: ceg,
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: { incluirPlano: false, aplicarExpurgos: true },
    eventos: [
      {
        ug: '1', tipo_codigo: 'HDF', campo_impacto: 'HDF',
        inicio: '2027-01-01', termino: '2027-01-31',
        horas_brutas: 6.607955, expurgo_horas: 0, classificacao: 'GUM'
      },
      {
        ug: '1', tipo_codigo: 'MPP2', campo_impacto: 'HDP',
        inicio: '2027-01-01', termino: '2027-01-31',
        horas_brutas: hpDec, expurgo_horas: 0, classificacao: 'GUM'
      },
      {
        ug: '2', tipo_codigo: 'HDF', campo_impacto: 'HDF',
        inicio: '2027-01-01', termino: '2027-01-31',
        horas_brutas: 6.607955, expurgo_horas: 0, classificacao: 'GUM'
      },
      {
        ug: '2', tipo_codigo: 'MOD', campo_impacto: 'HDP',
        inicio: '2027-01-01', termino: '2027-01-31',
        horas_brutas: hpDec, expurgo_horas: hpDec, classificacao: 'GIM'
      },
      {
        ug: '1', tipo_codigo: 'HDF', campo_impacto: 'HDF',
        inicio: '2027-02-01', termino: '2027-02-28',
        horas_brutas: 5.968476, expurgo_horas: 0, classificacao: 'GUM'
      },
      {
        ug: '1', tipo_codigo: 'MPP1', campo_impacto: 'HDP',
        inicio: '2027-02-01', termino: '2027-02-10',
        horas_brutas: 240, expurgo_horas: 0, classificacao: 'GUM'
      }
    ]
  }, dados);

  const { merged } = buildScenarioMergedEditions(dados, scenario);
  assert.deepEqual(merged['2027-01|1'], { HDP: 744 });
  assert.deepEqual(merged['2027-01|2'], { HRD: 744 });
  assert.deepEqual(merged['2027-02|1'], { HDP: 240, HDF: 5.968476 });

  // buildFilteredOfficialEditions aplica precedência HDCE > HRD > HDP > HEDP > HDF > HEDF
  const dadosOficiais = {
    ...dados,
    manutencoes_eventos: [
      ...dados.manutencoes_eventos,
      {
        id_evento: 701,
        cod_ceg: ceg,
        numero_ug: 1,
        ug_str: 'UG01',
        tipo_manut: 'HDF',
        campo_impacto: 'HDF',
        classificador: 'GUM',
        estagio: 'Planejado',
        data_inicio: '2027-04-01',
        data_fim: '2027-04-01',
        retorno_diario: false,
        horas_brutas: 6.394795,
        expurgo_horas: 0,
        destino_expurgo: '',
        descricao_breve: 'HDF simulado oficial',
        ativa_no_plano: true
      },
      {
        id_evento: 702,
        cod_ceg: ceg,
        numero_ug: 1,
        ug_str: 'UG01',
        tipo_manut: 'MPP2',
        campo_impacto: 'HDP',
        classificador: 'GUM',
        estagio: 'Programado',
        data_inicio: '2027-04-01',
        data_fim: '2027-04-30',
        retorno_diario: false,
        horas_brutas: 720,
        expurgo_horas: 0,
        destino_expurgo: 'HRD',
        descricao_breve: 'Mês inteiro HDP',
        ativa_no_plano: true
      }
    ]
  };
  const filtered = buildFilteredOfficialEditions(dadosOficiais, {
    codCeg: ceg,
    horizonte: 12,
    aplicarExpurgos: true,
    oficialExclusoes: [501]
  });
  assert.deepEqual(filtered.edicoes['2027-04|1'], { HDP: 720 });
});

test('buildMonthlyFlowEventsIndex classifica eventos oficiais TIPO=HDF como categoria forc', async () => {
  const { buildMonthlyFlowEventsIndex } = await import('../public/js/fid-flow-tooltip.mjs');
  const dados = await buildFixtureDados();
  const ceg = 'UHE.TEST.001';
  dados.manutencoes_eventos.push({
    id_evento: 801,
    cod_ceg: ceg,
    numero_ug: 1,
    ug_str: 'UG01',
    tipo_manut: 'HDF',
    campo_impacto: 'HDF',
    classificador: 'GUM',
    estagio: 'Planejado',
    data_inicio: '2027-08-01',
    data_fim: '2027-08-01',
    retorno_diario: false,
    horas_brutas: 6.607955,
    expurgo_horas: 0,
    destino_expurgo: '',
    descricao_breve: 'Manutenção simulada (FID)',
    ativa_no_plano: true
  });

  const byMonth = buildMonthlyFlowEventsIndex({
    dados,
    codCeg: ceg,
    horizonte: 12,
    incluirPlano: true,
    aplicarExpurgos: true
  });
  const aug = byMonth.get('2027-08');
  assert.ok(aug);
  const hdfEv = aug.find((item) => item.tipo === 'HDF');
  assert.ok(hdfEv);
  assert.equal(hdfEv.categoria, 'forc');
  assert.equal(hdfEv.prog, 0);
  assert.ok(Math.abs(hdfEv.forc - 6.607955) < 1e-6);
});
