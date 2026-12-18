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

async function buildFixtureDados(base = '2026-12') {
  const { moverMes, horasMes } = await enginePromise;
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

test('exporta a matriz e as séries do Comparador na janela comum de 242 meses', async () => {
  const { buildOfficialBaselineScenario, evaluateScenarioProjection, normalizeScenario, sliceScenarioMetrics } = await modelPromise;
  const { buildFidScenarioExport } = await import('../public/js/fid-scenario-export.mjs');
  const data = await buildFixtureDados('2026-11');
  const codCeg = data.usinas[0].cod_ceg;
  const periodosReferencia = [{ inicio: '2027-03', idRefPct: 99.5 }];
  const scenario = normalizeScenario({
    id: 77, nome: 'Cenário 1', cod_ceg: codCeg, horizonte_meses: 242,
    config: {
      idRefPct: 97,
      periodosReferencia,
      incluirPlano: false,
      aplicarExpurgos: true,
      edicoesManuais: { '2046-12|1': { HEDF: 12.345678, HEDP: 10, HDCE: 7 } }
    },
    eventos: [{
      ug: 1, tipo_codigo: 'MPP1', campo_impacto: 'HDP', inicio: '2046-08-01', termino: '2046-08-20',
      horas_brutas: 480, expurgada: true, expurgo_horas: 24
    }]
  }, data);
  const official = buildOfficialBaselineScenario(data, codCeg, 242, { idRefPct: 97, periodosReferencia, aplicarExpurgos: true });
  const selectedEval = evaluateScenarioProjection(data, scenario);
  const officialEval = evaluateScenarioProjection(data, official);
  const projection = {
    ...selectedEval,
    planProj: { resultados: [{ mes: '2026-12', fid_bruto: 0.5 }] }
  };
  const input = { data, scenario, name: scenario.nome, projection, flow: [], results: {} };
  const { comparador, deterministico } = JSON.parse(buildFidScenarioExport(input).json);
  assert.deepEqual(comparador.janela, {
    mes_inicio: '2026-12', mes_fim: '2047-01', total_meses: 242, mes_base_ons: '2026-11'
  });
  const [base, selected] = comparador.cenarios;
  assert.equal(comparador.base_delta_id, base.id);
  assert.equal(base.plano_oficial, true);
  assert.equal(base.incluir_plano, true);
  assert.equal(base.quantidade_eventos, null);
  assert.equal(selected.cenario_id, 77);
  assert.equal(selected.plano_oficial, false);
  assert.equal(selected.incluir_plano, false);
  assert.equal(selected.quantidade_eventos, 1);
  assert.equal(base.cod_ceg, selected.cod_ceg);
  assert.equal(base.aplicar_expurgos, selected.aplicar_expurgos);
  assert.equal(deterministico.series_mensais[0].fid_bruto_plano, 0.5);
  assert.notEqual(base.series_mensais[0].fid_bruto, 0.5);
  for (const [entry, evaluation] of [[base, officialEval], [selected, selectedEval]]) {
    const { rows, lastRes, minFidRes, riskMonths, totals, margem } = sliceScenarioMetrics(evaluation, '2026-12', '2047-01');
    assert.deepEqual(entry.series_mensais, rows.map((row) => {
      const { HDP, HEDP, HDF, HEDF, HRD, HDCE } = evaluation.byMonthHours.get(row.mes);
      return {
        mes: row.mes, id: row.id_verificado, idr: row.id_referencia, fid_bruto: row.fid_bruto,
        fid_mra: row.fid_mra, teifa: row.teifa, teip: row.teip,
        hdp: HDP, hedp: HEDP, hdf: HDF, hedf: HEDF, hrd: HRD, hdce: HDCE
      };
    }));
    assert.deepEqual(entry.kpis, {
      id_final: lastRes.id_verificado, fid_bruto_final: lastRes.fid_bruto, fid_mra_final: lastRes.fid_mra,
      pior_fid_bruto: minFidRes.fid_bruto, pior_fid_mes: minFidRes.mes, meses_fid_menor_1: riskMonths,
      teifa_final: lastRes.teifa, teip_final: lastRes.teip, headroom_hdp_h: margem.margem_horas_hdp_ug_media,
      headroom_dias_ug: margem.margem_dias_hdp_ug_media,
      hdp_total_h: totals.HDP + totals.HEDP, hdf_total_h: totals.HDF + totals.HEDF, expurgo_total_h: totals.HRD + totals.HDCE
    });
  }
  assert.equal(base.series_mensais[0].idr, 0.97);
  assert.equal(base.series_mensais[3].idr, 0.995);
  assert.equal(base.series_mensais[3].hrd, 24);
  assert.equal(selected.series_mensais[3].hrd, 0);
  assert.equal(selected.kpis.hdf_total_h, 12.345678);
  assert.notEqual(base.kpis.id_final, selected.kpis.id_final);

  const withoutExclusions = { ...scenario, aplicarExpurgos: false };
  const { cenarios } = JSON.parse(buildFidScenarioExport({ ...input, scenario: withoutExclusions }).json).comparador;
  assert.deepEqual(cenarios.map((entry) => entry.aplicar_expurgos), [false, false]);
  assert.equal(cenarios[0].kpis.hdp_total_h, 216);
  assert.equal(cenarios[0].kpis.expurgo_total_h, 0);
  assert.equal(cenarios[1].kpis.hdp_total_h, 490);
  assert.equal(cenarios[1].kpis.expurgo_total_h, 7);

  const withoutHistory = { ...data, mensal: [] };
  const partial = JSON.parse(buildFidScenarioExport({ ...input, data: withoutHistory }).json).comparador;
  assert.equal(partial.cenarios[0].series_mensais[0].id, null);
  assert.equal(partial.cenarios[0].series_mensais[0].hdp, 0);
  const offline = JSON.parse(buildFidScenarioExport({ ...input, data: { ...data, sql_conectado: false } }).json);
  assert.equal(offline.comparador, null);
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

test('authorizationService separates FID subpages from the maintenance hour-meter page', async () => {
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

  assert.deepEqual({ ...PAGE_APPLICATIONS['/fid-compare.html'] }, { application: 'ENGENHARIA', module: 'SIMULADOR_FID' });
  assert.deepEqual({ ...PAGE_APPLICATIONS['/fid-scenario-planning.html'] }, { application: 'ENGENHARIA', module: 'SIMULADOR_FID' });
  assert.equal(PAGE_APPLICATIONS['/fid-plan-simulator.html'], 'PLANEJAMENTO');
  assert.deepEqual({ ...PAGE_APPLICATIONS['/fid-stochastic.html'] }, { application: 'ENGENHARIA', module: 'SIMULADOR_FID' });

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
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-stochastic.html'),
    { statusCode: 403 }
  );

  granted = [{ application: 'ENGENHARIA', permission: 'VISUALIZAR', module: 'SIMULADOR_FID', plantId: 10 }];
  await authorizePage({ id: 42, admin: false }, '/fid-compare.html');
  await authorizePage({ id: 42, admin: false }, '/fid-scenario-planning.html');
  await authorizePage({ id: 42, admin: false }, '/fid-stochastic.html');
  await assert.rejects(
    () => authorizePage({ id: 42, admin: false }, '/fid-plan-simulator.html'),
    { statusCode: 403 }
  );

  granted = [{ application: 'PLANEJAMENTO', permission: 'VISUALIZAR', module: 'GERAL', plantId: 10 }];
  await authorizePage({ id: 42, admin: false }, '/fid-plan-simulator.html');
  await assert.rejects(
    () => authorizePage({ id: 42, admin: false }, '/fid-compare.html'),
    { statusCode: 403 }
  );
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
    'fid-stochastic.html',
    'fid-simulator.html',
    'index.html',
    'planning.html',
    'availability.html',
    'failure-analysis.html',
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

    assert.ok(html.includes('data-ctg-sidebar'), page + ' deve montar a sidebar compartilhada');
    assert.ok(html.includes('/js/sidebar.mjs'), page + ' deve carregar a navegação compartilhada');
  }

  const sidebar = fs.readFileSync(path.resolve(__dirname, '../public/js/sidebar.mjs'), 'utf8');
  for (const ref of ['/fid-compare.html', '/fid-scenario-planning.html', '/fid-plan-simulator.html', '/fid-stochastic.html']) {
    assert.ok(sidebar.includes(ref), 'Destino ausente na sidebar: ' + ref);
  }
  assert.match(sidebar, /id="maintenance-nav-submenu"[^>]*>[^]*?href="\/fid-plan-simulator\.html"[^<]*><i[^>]*><\/i><span>Horímetro UGs<\/span>[^]*?<\/div>/);
  assert.doesNotMatch(sidebar.match(/id="sim-nav-submenu"[^>]*>[^]*?<\/div>/)[0], /fid-plan-simulator\.html/);
  for (const page of htmlPages.filter((name) => name.startsWith('fid-') && name !== 'fid-plan-simulator.html').concat('fid-calendar-optimizer.html')) {
    const html = fs.readFileSync(path.resolve(__dirname, '../public', page), 'utf8');
    assert.doesNotMatch(html, /href="\/fid-plan-simulator\.html/);
  }
  for (const match of sidebar.matchAll(/data-local-icon="([^"]+)"/g)) {
    assert.ok(existingIcons.has(match[1]), 'Ícone inexistente na sidebar: ' + match[1]);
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

test('Planejamento do Cenário carrega o rascunho compartilhado e grava alterações do editor no cenário original', async (t) => {
  const { createFidCollaboration } = await import('../public/js/fid-collaboration.mjs');
  const service = require('../backend/services/fidCollabService');
  const dados = await buildFixtureDados();
  const owner = { id: 7, name: 'Autor' };
  const editor = { id: 8, name: 'Editor' };
  const scenario = {
    id: 42, plantId: 10, cod_ceg: dados.usinas[0].cod_ceg, nome: 'Estudo compartilhado',
    horizonte_meses: 12, mes_base: dados.mes_base, criado_em: '2026-12-07T12:00:00.000Z',
    isOwner: false, compartilhado_comigo: true, compartilhado_permissao: 'editor',
    config: {}, eventos: []
  };
  const room = await service.getOrCreateRoom(scenario.id, async () => scenario);
  t.after(() => service.closeAll());
  const event = {
    _uid: 'owner-event', ug: 'ALL', ugs: [1, 2], tipo_id: 2, tipo_codigo: 'MOD',
    inicio: '2027-06-10', termino: '2027-06-12', horas_brutas: 72, estagio: 'Reprogramado'
  };
  await service.applyClientPatch(scenario.id, {
    user: owner,
    draft: { ...scenario, eventos: [event] },
    revision: { epoch: room.epoch, rev: room.rev }
  });

  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, { classList: { add() {}, remove() {} } });
    return elements.get(selector);
  };
  const writes = [];
  let canEdit = true;
  let persisted;
  const basePath = '/api/fid-simulator/scenarios/42';
  const context = vm.createContext({
    ...await modelPromise,
    replaceScenarioUrl() {},
    updateScenarioLinks() {},
    createFidCollaboration,
    renderFidCollaborationPresence() {},
    createToast: () => () => {},
    structuredClone,
    URL,
    document: {
      querySelector: (selector) => selector.includes('[open]') ? null : element(selector),
      body: { classList: { contains: () => false } }
    },
    window: { location: { href: 'http://localhost/fid-scenario-planning.html' }, history: { replaceState() {} } },
    canAccess: (...args) => args.join('/') === 'ENGENHARIA/SALVAR_CENARIO/10/SIMULADOR_FID',
    getJson: async () => ({ item: { ...scenario, canEdit } }),
    async fetch(url, { method, body }) {
      if (method === 'GET') {
        const query = new URL(url, 'http://localhost').searchParams;
        const snapshot = service.pollRoomState(room, {
          clientId: query.get('clientId'), sinceRev: query.get('since'), epoch: query.get('epoch'),
          user: editor, role: canEdit ? 'editor' : 'leitura', canEdit
        });
        return { ok: true, json: async () => structuredClone(snapshot) };
      }
      const payload = JSON.parse(body);
      writes.push([method, url]);
      parseScenarioPayload(method === 'POST' ? payload.draft : payload);
      const result = method === 'POST'
        ? await service.applyClientPatch(scenario.id, { ...payload, user: editor })
        : { item: await service.saveScenario(scenario.id, {
          payload, by: editor,
          persist: async (version) => {
            assert.equal(version, scenario.criado_em);
            persisted = payload;
            return { id: scenario.id, alterado_em: '2026-12-07T12:01:00.000Z', persisted: true };
          }
        }) };
      return { ok: true, json: async () => result };
    },
    dados
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-scenario-planning.js'), 'utf8');
  vm.runInContext(source.replace(/^import\s+[\s\S]*?;\s*/gm, '').replace('void init();', `
    state.dados = dados;
    unitFilter = typeFilter = { clear() {}, reset() {} };
    renderWorkspace = populatePlantFilters = populateScenarioPicker = () => {};
  `), context);
  const run = (code) => vm.runInContext(code, context);
  t.after(() => run('collaboration.close()'));

  await run('selectScenarioById(42)');
  await new Promise(setImmediate);
  assert.match(element('#sp-scenario-subtitle').textContent, /Edição colaborativa/);
  assert.equal(element('#btn-sp-save').disabled, false);
  assert.equal(run('state.scenario.eventos[0]._uid'), event._uid);
  run("removeMaintenanceFromScenario({ origin: 'official', officialId: 501 });");
  await run('saveCurrentScenario()');
  assert.deepEqual(writes, [['POST', basePath + '/collab/patch'], ['PUT', basePath]]);
  assert.deepEqual(persisted.config.oficialExclusoes, [501]);
  assert.deepEqual(persisted.eventos[0].ugs, event.ugs);
  assert.equal(persisted.eventos[0].tipo_id, event.tipo_id);
  assert.equal(persisted.eventos[0].estagio, event.estagio);
  assert.equal(element('#sp-dirty-pill').hidden, true);

  canEdit = false;
  await run('selectScenarioById(42)');
  await new Promise(setImmediate);
  assert.equal(element('#btn-sp-save').hidden, true);
  assert.equal(element('#btn-sp-save-as').hidden, false);
  await run('saveCurrentScenario()');
  assert.equal(writes.length, 2);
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

function createMockGanttDom() {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name); return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return Boolean(force);
      },
      contains: (name) => set.has(name)
    };
  };

  const makeEl = (tagName, { classes = [], dataset = {}, rect = { left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 } } = {}) => {
    const listeners = new Map();
    const styles = new Map();
    const classList = makeClassList();
    classes.forEach((c) => classList.add(c));
    const el = {
      tagName: tagName.toUpperCase(),
      dataset: { ...dataset },
      classList,
      children: [],
      parentNode: null,
      isConnected: true,
      style: {
        setProperty: (k, v) => styles.set(k, String(v)),
        getPropertyValue: (k) => styles.get(k) || '',
        left: '',
        top: ''
      },
      get className() {
        return '';
      },
      set className(val) {
        String(val).split(/\s+/).filter(Boolean).forEach((c) => classList.add(c));
      },
      getBoundingClientRect: () => ({ ...rect }),
      appendChild: (child) => {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      remove: () => {
        if (el.parentNode) {
          el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
          el.parentNode = null;
        }
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener: (type, fn) => {
        listeners.get(type)?.delete(fn);
      },
      dispatch: (type, event = {}) => {
        const evt = {
          preventDefault: () => { evt.defaultPrevented = true; },
          stopPropagation: () => {},
          target: el,
          ...event
        };
        for (const fn of (listeners.get(type) || [])) fn(evt);
        return evt;
      },
      closest: (selector) => {
        const tokens = String(selector).split(',').map((s) => s.trim());
        let cur = el;
        while (cur) {
          for (const tok of tokens) {
            if (tok.startsWith('.') && cur.classList.contains(tok.slice(1))) return cur;
            if (tok === '[data-gantt-draggable="1"]' && cur.dataset?.ganttDraggable === '1') return cur;
            if (tok === '[data-gantt-item]' && cur.dataset?.ganttItem != null) return cur;
            if (tok.toUpperCase() === cur.tagName) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector: (selector) => el.querySelectorAll(selector)[0] || null,
      querySelectorAll: (selector) => {
        const out = [];
        const match = (node) => {
          if (selector.startsWith('.')) return node.classList.contains(selector.slice(1));
          if (selector === '[data-gantt-item]') return node.dataset?.ganttItem != null;
          return false;
        };
        const walk = (node) => {
          for (const child of node.children) {
            if (match(child)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      }
    };
    return el;
  };

  const winListeners = new Map();
  const docListeners = new Map();
  let openDialogs = 0;

  const body = makeEl('body');
  const container = makeEl('div', { classes: ['gantt-scroll'], rect: { left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400 } });
  const root = makeEl('div', { classes: ['gantt'] });
  container.appendChild(root);

  const row1 = makeEl('div', { classes: ['gantt-row'], dataset: { unitId: '101', plantId: '10' }, rect: { left: 0, top: 40, width: 800, height: 52, right: 800, bottom: 92 } });
  const track1 = makeEl('div', { classes: ['gantt-track'], rect: { left: 200, top: 40, width: 600, height: 52, right: 800, bottom: 92 } });
  const bar1 = makeEl('button', { classes: ['gantt-bar'], dataset: { ganttDraggable: '1', ganttItem: '1' }, rect: { left: 250, top: 57, width: 60, height: 18, right: 310, bottom: 75 } });
  bar1.style.setProperty('--start', '10%');
  bar1.style.setProperty('--width', '10%');
  track1.appendChild(bar1);
  row1.appendChild(track1);

  const row2 = makeEl('div', { classes: ['gantt-row'], dataset: { unitId: '102', plantId: '10' }, rect: { left: 0, top: 92, width: 800, height: 52, right: 800, bottom: 144 } });
  const track2 = makeEl('div', { classes: ['gantt-track'], rect: { left: 200, top: 92, width: 600, height: 52, right: 800, bottom: 144 } });
  row2.appendChild(track2);

  const row3 = makeEl('div', { classes: ['gantt-row'], dataset: { unitId: '201', plantId: '20' }, rect: { left: 0, top: 144, width: 800, height: 52, right: 800, bottom: 196 } });
  const track3 = makeEl('div', { classes: ['gantt-track'], rect: { left: 200, top: 144, width: 600, height: 52, right: 800, bottom: 196 } });
  row3.appendChild(track3);

  root.appendChild(row1);
  root.appendChild(row2);
  root.appendChild(row3);

  const mockWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: () => 0,
    getSelection: () => ({ toString: () => '' }),
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => winListeners.get(type)?.delete(fn),
    dispatch: (type, event = {}) => {
      const evt = { preventDefault: () => { evt.defaultPrevented = true; }, ...event };
      for (const fn of [...(winListeners.get(type) || [])]) fn(evt);
      return evt;
    }
  };

  const mockDocument = {
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    querySelector: (selector) => {
      if (selector === 'dialog[open]') return openDialogs > 0 ? {} : null;
      return null;
    },
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => docListeners.get(type)?.delete(fn),
    dispatch: (type, event = {}) => {
      const evt = { preventDefault: () => { evt.defaultPrevented = true; }, ...event };
      for (const fn of [...(docListeners.get(type) || [])]) fn(evt);
      return evt;
    }
  };

  return {
    container,
    root,
    row1,
    track1,
    bar1,
    row2,
    track2,
    row3,
    track3,
    mockWindow,
    mockDocument,
    setOpenDialogs: (n) => { openDialogs = n; }
  };
}

test('findRowAtClientY, formatDragBadgeText, and shouldIgnoreClipboardShortcut handle cross-UG and clipboard guards', async () => {
  const { findRowAtClientY, formatDragBadgeText, shouldIgnoreClipboardShortcut } = await ganttDragPromise;

  const rows = [
    { id: 'r1', getBoundingClientRect: () => ({ top: 100, bottom: 152 }) },
    { id: 'r2', getBoundingClientRect: () => ({ top: 152, bottom: 204 }) }
  ];
  assert.equal(findRowAtClientY(rows, 99), null);
  assert.equal(findRowAtClientY(rows, 120).id, 'r1');
  assert.equal(findRowAtClientY(rows, 180).id, 'r2');
  assert.equal(findRowAtClientY(rows, 205), null);

  const samePlantMove = formatDragBadgeText(
    { start: '2027-04-10', end: '2027-04-12', deltaDays: 0, durationDays: 3, changed: false },
    'move',
    {
      origTarget: { key: '10:101', plantId: 10, label: 'UHE Jupiá / UG-01', shortLabel: 'UG-01' },
      nextTarget: { key: '10:102', plantId: 10, label: 'UHE Jupiá / UG-02', shortLabel: 'UG-02' }
    }
  );
  assert.equal(samePlantMove, 'UG-01 → UG-02 · 10/04/2027 → 12/04/2027 (mesmas datas)');

  const crossPlantShifted = formatDragBadgeText(
    { start: '2027-04-15', end: '2027-04-17', deltaDays: 5, durationDays: 3, changed: true },
    'move',
    {
      origTarget: { key: '10:101', plantId: 10, label: 'Jupiá / UG-01', shortLabel: 'UG-01' },
      nextTarget: { key: '20:201', plantId: 20, label: 'Ilha / UG-01', shortLabel: 'UG-01' }
    }
  );
  assert.equal(crossPlantShifted, 'Jupiá / UG-01 → Ilha / UG-01 · 15/04/2027 → 17/04/2027 (+5 d)');

  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'c' }, { isCopy: true, hasOpenDialog: () => false, selectionText: '' }), false);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'c' }, { isCopy: true, hasOpenDialog: () => true, selectionText: '' }), true);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'c' }, { isCopy: true, hasOpenDialog: () => false, selectionText: 'texto' }), true);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'v' }, { isCopy: false, hasOpenDialog: () => false, selectionText: 'texto' }), false);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'c', target: { tagName: 'INPUT' } }, { hasOpenDialog: () => false, selectionText: '' }), true);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, shiftKey: true, key: 'c' }, { hasOpenDialog: () => false, selectionText: '' }), true);
  assert.equal(shouldIgnoreClipboardShortcut({ ctrlKey: true, key: 'c' }, { isActive: () => false, hasOpenDialog: () => false, selectionText: '' }), true);
});

test('attachGanttDrag supports vertical cross-UG drag with preserved dates, forbidden rows, and resize lock', async () => {
  const { attachGanttDrag } = await ganttDragPromise;
  const dom = createMockGanttDom();
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = dom.mockWindow;
  global.document = dom.mockDocument;

  try {
    const item = { id: 1, start: '2027-03-01', end: '2027-03-05', unitId: 101, plantId: 10 };
    const drops = [];
    attachGanttDrag({
      container: dom.container,
      year: 2027,
      getItem: () => item,
      getRowTarget: (row) => {
        if (!row || row.dataset.plantId === '20') return null;
        return { key: `${row.dataset.plantId}:${row.dataset.unitId}`, unitId: Number(row.dataset.unitId), shortLabel: `UG-${row.dataset.unitId}` };
      },
      onDrop: (payload) => drops.push(payload)
    });

    // 1) Pure vertical drag from row1 (top 40..92) to row2 (top 92..144) with dx = 0
    dom.root.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 280, clientY: 66, target: dom.bar1 });
    dom.mockWindow.dispatch('pointermove', { clientX: 280, clientY: 118 });
    assert.equal(dom.row2.classList.contains('is-gantt-drop-target'), true);
    assert.equal(dom.bar1.classList.contains('is-moved-away'), true);
    assert.equal(dom.track2.children.length, 1);

    dom.mockWindow.dispatch('pointerup');
    assert.equal(drops.length, 1);
    assert.equal(drops[0].targetChanged, true);
    assert.equal(drops[0].origTarget.unitId, 101);
    assert.equal(drops[0].target.unitId, 102);
    assert.equal(drops[0].newStart, '2027-03-01');
    assert.equal(drops[0].newEnd, '2027-03-05');

    // Calling revert() cleans proxy, ghost, and highlight classes
    drops[0].revert();
    assert.equal(dom.track2.children.length, 0);
    assert.equal(dom.row2.classList.contains('is-gantt-drop-target'), false);
    assert.equal(dom.bar1.classList.contains('is-moved-away'), false);

    // 2) Dragging onto forbidden row (plantId=20) blocks drop
    dom.root.dispatch('pointerdown', { button: 0, pointerId: 2, clientX: 280, clientY: 66, target: dom.bar1 });
    dom.mockWindow.dispatch('pointermove', { clientX: 280, clientY: 165 });
    assert.equal(dom.row3.classList.contains('is-gantt-drop-forbidden'), true);
    dom.mockWindow.dispatch('pointerup');
    assert.equal(drops.length, 1);
    assert.equal(dom.row3.classList.contains('is-gantt-drop-forbidden'), false);

    // 3) Resize edge (offsetX <= 6px on bar left=250) locks to original row even if Y moves onto row2
    dom.root.dispatch('pointerdown', { button: 0, pointerId: 3, clientX: 252, clientY: 66, target: dom.bar1 });
    dom.mockWindow.dispatch('pointermove', { clientX: 280, clientY: 118 });
    dom.mockWindow.dispatch('pointerup');
    assert.equal(drops.length, 2);
    assert.equal(drops[1].mode, 'resize-start');
    assert.equal(drops[1].targetChanged, false);
    assert.equal(drops[1].target.unitId, 101);
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('attachGanttClipboard handles Ctrl+C, multi-row Ctrl+V, forbidden rows, Escape, and open dialogs', async () => {
  const { attachGanttClipboard } = await ganttDragPromise;
  const dom = createMockGanttDom();
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = dom.mockWindow;
  global.document = dom.mockDocument;

  try {
    const item = { id: 1, description: 'MPP1 Teste' };
    const copies = [];
    const pastes = [];

    const clipboard = attachGanttClipboard({
      container: dom.container,
      isActive: () => true,
      barSelector: '[data-gantt-item]',
      getItemKey: (bar) => bar.dataset.ganttItem,
      getItem: (bar) => (bar.dataset.ganttItem === '1' ? item : null),
      getRowTarget: (row) => (row.dataset.plantId === '20' ? null : { unitId: Number(row.dataset.unitId) }),
      onCopy: (info) => copies.push(info),
      onPaste: (info) => pastes.push(info)
    });

    // Hover bar1 and press Ctrl+C
    dom.container.dispatch('pointermove', { target: dom.bar1 });
    const copyEvt = dom.mockDocument.dispatch('keydown', { key: 'c', ctrlKey: true });
    assert.equal(copyEvt.defaultPrevented, true);
    assert.equal(copies.length, 1);
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), true);

    // Move pointer to row2 and press Ctrl+V
    dom.container.dispatch('pointermove', { target: dom.track2 });
    const pasteEvt1 = dom.mockDocument.dispatch('keydown', { key: 'v', ctrlKey: true });
    assert.equal(pasteEvt1.defaultPrevented, true);
    assert.equal(pastes.length, 1);
    assert.equal(pastes[0].forbiddenRow, false);
    assert.equal(pastes[0].target.unitId, 102);

    // Press Ctrl+V again on row1 (repeatable paste)
    dom.container.dispatch('pointermove', { target: dom.track1 });
    dom.mockDocument.dispatch('keydown', { key: 'v', ctrlKey: true });
    assert.equal(pastes.length, 2);
    assert.equal(pastes[1].target.unitId, 101);

    // Paste onto forbidden row3
    dom.container.dispatch('pointermove', { target: dom.track3 });
    dom.mockDocument.dispatch('keydown', { key: 'v', ctrlKey: true });
    assert.equal(pastes.length, 3);
    assert.equal(pastes[2].forbiddenRow, true);
    assert.equal(pastes[2].target, null);

    // Open dialog blocks Ctrl+V
    dom.setOpenDialogs(1);
    const blockedEvt = dom.mockDocument.dispatch('keydown', { key: 'v', ctrlKey: true });
    assert.equal(blockedEvt.defaultPrevented, undefined);
    assert.equal(pastes.length, 3);
    dom.setOpenDialogs(0);

    // Escape clears copied highlight
    dom.mockDocument.dispatch('keydown', { key: 'Escape' });
    assert.equal(clipboard.getCopied(), null);
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), false);

    clipboard.destroy();
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('Planejamento e Planejamento do Cenário integram troca de UG, duplicação Ctrl+C/V e cache-busters sincronizados', () => {
  const planningHtml = fs.readFileSync(path.resolve(__dirname, '../public/planning.html'), 'utf8');
  const planningJs = fs.readFileSync(path.resolve(__dirname, '../public/js/planning.js'), 'utf8');
  const scenarioHtml = fs.readFileSync(path.resolve(__dirname, '../public/fid-scenario-planning.html'), 'utf8');
  const scenarioJs = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-scenario-planning.js'), 'utf8');
  const controlsMjs = fs.readFileSync(path.resolve(__dirname, '../public/js/gantt-controls.mjs'), 'utf8');

  // HTML structure & CSP compliance
  assert.equal(planningHtml.includes('id="gantt-duplicate-dialog"'), true);
  assert.equal(planningHtml.includes('id="gantt-duplicate-form"'), true);
  assert.match(planningHtml, /id="gantt-reschedule-form"[\s\S]*name="unitId"/);
  assert.match(scenarioHtml, /id="form-sp-reschedule"[\s\S]*name="ug"/);
  assert.equal(/\son[a-z]+\s*=/i.test(planningHtml), false);
  assert.equal(/\son[a-z]+\s*=/i.test(scenarioHtml), false);

  // JS integration
  assert.equal(planningJs.includes('attachGanttClipboard('), true);
  assert.equal(planningJs.includes('getRowTarget: getPlanningRowTarget'), true);
  assert.equal(planningJs.includes('openGanttDuplicateDialog('), true);
  assert.equal(planningJs.includes('dailyReturn: Boolean(source.dailyReturn)'), true);
  assert.equal(scenarioJs.includes('attachGanttClipboard('), true);
  assert.equal(scenarioJs.includes('getRowTarget: getScenarioRowTarget'), true);
  assert.equal(scenarioJs.includes('duplicateMaintenanceInScenario('), true);

  // Cache-buster sync
  const uiVersion = '20261210-1';
  const ganttDragVersion = '20261210-1';
  const planningControlsVersion = '20261208-5';
  const planningScriptVersion = '20261217-xlsx';
  const scenarioPlanningVersion = '20261214-1';
  const planningVersion = '20261215-cascade';
  assert.equal(controlsMjs.includes(`./gantt-drag.mjs?v=${ganttDragVersion}`), true);
  assert.equal(planningJs.includes(`./gantt-drag.mjs?v=${ganttDragVersion}`), true);
  assert.equal(planningJs.includes(`./gantt-controls.mjs?v=${planningControlsVersion}`), true);
  assert.equal(planningJs.includes(`./ui-feedback.mjs?v=${uiVersion}`), true);
  assert.equal(scenarioJs.includes(`./gantt-drag.mjs?v=${ganttDragVersion}`), true);
  assert.equal(scenarioJs.includes(`./gantt-controls.mjs?v=${planningControlsVersion}`), true);
  assert.equal(scenarioJs.includes(`./ui-feedback.mjs?v=${uiVersion}`), true);
  assert.equal(planningHtml.includes(`/css/planning.css?v=${planningVersion}`), true);
  assert.equal(planningHtml.includes(`/js/planning.js?v=${planningScriptVersion}`), true);
  assert.equal(scenarioHtml.includes(`/css/planning.css?v=${planningVersion}`), true);
  assert.equal(scenarioHtml.includes(`/js/fid-scenario-planning.js?v=${scenarioPlanningVersion}`), true);

  // Manual hours checkbox & high-precision inputs
  const simulatorHtml = fs.readFileSync(path.resolve(__dirname, '../public/fid-simulator.html'), 'utf8');
  assert.equal(planningHtml.includes('id="planning-manual-hours-wrap"'), true);
  assert.equal(planningHtml.includes('name="manualHoursEnabled"'), true);
  assert.equal(planningJs.includes('manualHours:'), true);
  assert.equal(scenarioHtml.includes('id="sp-ev-horas" type="number" min="0" step="any"'), true);
  assert.equal(scenarioHtml.includes('id="sp-ev-expurgo" type="number" min="0" step="any"'), true);
  assert.equal(simulatorHtml.includes('step="any" min="0" name="horas_brutas" id="ev-horas-brutas"'), true);
  assert.equal(simulatorHtml.includes('step="any" min="0" name="expurgo_horas" id="ev-expurgo"'), true);

  // Shortcuts Ctrl+X, Ctrl+Z, Ctrl+S, Delete & global modal Enter confirmation
  const authSessionJs = fs.readFileSync(path.resolve(__dirname, '../public/js/auth-session.js'), 'utf8');
  const uiFeedbackJs = fs.readFileSync(path.resolve(__dirname, '../public/js/ui-feedback.mjs'), 'utf8');
  assert.equal(planningJs.includes('onCut:'), true);
  assert.equal(planningJs.includes('onDelete:'), true);
  assert.equal(planningJs.includes('onUndo:'), true);
  assert.equal(planningJs.includes('onSave:'), true);
  assert.equal(planningJs.includes('undoLastPlanningAction'), true);
  assert.equal(scenarioJs.includes('onCut:'), true);
  assert.equal(scenarioJs.includes('onDelete:'), true);
  assert.equal(scenarioJs.includes('onUndo: undoLastScenarioAction'), true);
  assert.equal(scenarioJs.includes('onSave: handleScenarioSaveShortcut'), true);
  assert.equal(scenarioJs.includes('moveMaintenanceInScenario'), true);
  assert.equal(authSessionJs.includes(`import { bindGlobalModalEnterConfirm } from './ui-feedback.mjs?v=${uiVersion}';`), true);
  assert.equal(authSessionJs.includes('bindGlobalModalEnterConfirm();'), true);
  assert.equal(uiFeedbackJs.includes('export function bindGlobalModalEnterConfirm'), true);
});

test('attachGanttClipboard supports Ctrl+X (cut), Ctrl+Z (undo), and Ctrl+S (save)', async () => {
  const { attachGanttClipboard } = await ganttDragPromise;
  const dom = createMockGanttDom();
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = dom.mockWindow;
  global.document = dom.mockDocument;

  try {
    const item = { id: 1, description: 'MPP1 Corte' };
    const cuts = [];
    const pastes = [];
    let undoCount = 0;
    let saveCount = 0;

    const clipboard = attachGanttClipboard({
      container: dom.container,
      isActive: () => true,
      canUndo: () => true,
      canSave: () => true,
      barSelector: '[data-gantt-item]',
      getItemKey: (bar) => bar.dataset.ganttItem,
      getItem: (bar) => (bar.dataset.ganttItem === '1' ? item : null),
      getRowTarget: (row) => ({ unitId: Number(row.dataset.unitId) }),
      onCopy: () => {},
      onCut: (info) => cuts.push(info),
      onPaste: (info) => {
        pastes.push(info);
        if (info.mode === 'cut') info.clearClipboard();
      },
      onUndo: () => { undoCount += 1; },
      onSave: () => { saveCount += 1; }
    });

    // Ctrl+C then Ctrl+X switches highlight from copied to cut
    dom.container.dispatch('pointermove', { target: dom.bar1 });
    dom.mockDocument.dispatch('keydown', { key: 'c', ctrlKey: true });
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), true);

    const cutEvt = dom.mockDocument.dispatch('keydown', { key: 'x', ctrlKey: true });
    assert.equal(cutEvt.defaultPrevented, true);
    assert.equal(cuts.length, 1);
    assert.equal(cuts[0].mode, 'cut');
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), false);
    assert.equal(dom.bar1.classList.contains('is-gantt-cut'), true);

    // Ctrl+V triggers cut paste and clearClipboard clears .is-gantt-cut
    dom.container.dispatch('pointermove', { target: dom.track2 });
    dom.mockDocument.dispatch('keydown', { key: 'v', ctrlKey: true });
    assert.equal(pastes.length, 1);
    assert.equal(pastes[0].mode, 'cut');
    assert.equal(pastes[0].target.unitId, 102);
    assert.equal(dom.bar1.classList.contains('is-gantt-cut'), false);

    // Ctrl+Z triggers onUndo, but ignores Shift+Ctrl+Z, inputs, and open dialogs
    const undoEvt = dom.mockDocument.dispatch('keydown', { key: 'z', ctrlKey: true });
    assert.equal(undoEvt.defaultPrevented, true);
    assert.equal(undoCount, 1);

    dom.mockDocument.dispatch('keydown', { key: 'z', ctrlKey: true, shiftKey: true });
    assert.equal(undoCount, 1);

    dom.mockDocument.dispatch('keydown', { key: 'z', ctrlKey: true, target: { tagName: 'INPUT' } });
    assert.equal(undoCount, 1);

    dom.setOpenDialogs(1);
    dom.mockDocument.dispatch('keydown', { key: 'z', ctrlKey: true });
    assert.equal(undoCount, 1);

    // Ctrl+S defers when dialog is open and invokes onSave when closed
    const saveBlocked = dom.mockDocument.dispatch('keydown', { key: 's', ctrlKey: true });
    assert.equal(saveBlocked.defaultPrevented, undefined);
    assert.equal(saveCount, 0);

    dom.setOpenDialogs(0);
    const saveEvt = dom.mockDocument.dispatch('keydown', { key: 's', ctrlKey: true });
    assert.equal(saveEvt.defaultPrevented, true);
    assert.equal(saveCount, 1);

    clipboard.destroy();
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('attachGanttClipboard supports Delete key with permission, input, dialog, and clipboard guards', async () => {
  const { attachGanttClipboard } = await ganttDragPromise;
  const dom = createMockGanttDom();
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = dom.mockWindow;
  global.document = dom.mockDocument;

  try {
    let allowDelete = true;
    const item = { id: 1, description: 'MPP1 Excluir' };
    const deletes = [];

    const clipboard = attachGanttClipboard({
      container: dom.container,
      isActive: () => true,
      barSelector: '[data-gantt-item]',
      getItemKey: (bar) => bar.dataset.ganttItem,
      getItem: (bar) => (bar.dataset.ganttItem === '1' ? item : null),
      canDelete: () => allowDelete,
      onCopy: () => {},
      onDelete: (info) => {
        deletes.push(info);
        if (!info.denied) info.clearClipboardIfMatches();
      }
    });

    // No hovered/focused bar -> Delete does nothing and does not preventDefault
    const emptyDel = dom.mockDocument.dispatch('keydown', { key: 'Delete' });
    assert.equal(emptyDel.defaultPrevented, undefined);
    assert.equal(deletes.length, 0);

    // Hover bar1, copy it, then press Delete -> fires onDelete and clears matching clipboard
    dom.container.dispatch('pointermove', { target: dom.bar1 });
    dom.mockDocument.dispatch('keydown', { key: 'c', ctrlKey: true });
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), true);

    const delEvt = dom.mockDocument.dispatch('keydown', { key: 'Delete' });
    assert.equal(delEvt.defaultPrevented, true);
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].denied, false);
    assert.equal(deletes[0].key, '1');
    assert.equal(dom.bar1.classList.contains('is-gantt-copied'), false);

    // Modifiers, input target, and open dialog are ignored
    const modDel = dom.mockDocument.dispatch('keydown', { key: 'Delete', ctrlKey: true });
    assert.equal(modDel.defaultPrevented, undefined);
    const inputDel = dom.mockDocument.dispatch('keydown', { key: 'Delete', target: { tagName: 'INPUT' } });
    assert.equal(inputDel.defaultPrevented, undefined);
    dom.setOpenDialogs(1);
    const dlgDel = dom.mockDocument.dispatch('keydown', { key: 'Delete' });
    assert.equal(dlgDel.defaultPrevented, undefined);
    dom.setOpenDialogs(0);
    assert.equal(deletes.length, 1);

    // Disallowed bar triggers onDelete with denied: true
    allowDelete = false;
    const deniedDel = dom.mockDocument.dispatch('keydown', { key: 'Delete' });
    assert.equal(deniedDel.defaultPrevented, true);
    assert.equal(deletes.length, 2);
    assert.equal(deletes[1].denied, true);

    clipboard.destroy();
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('bindGlobalModalEnterConfirm confirms form/primary/read-only modals on Enter and Ctrl+S while preserving exceptions', async () => {
  const { findModalConfirmAction, confirmOpenModal, bindGlobalModalEnterConfirm } = await import('../public/js/ui-feedback.mjs');

  const makeModalNode = (tagName, opts = {}) => {
    const node = {
      tagName: tagName.toUpperCase(),
      type: opts.type || '',
      value: opts.value || '',
      disabled: Boolean(opts.disabled),
      hidden: Boolean(opts.hidden),
      className: opts.className || '',
      attrs: { ...(opts.attrs || {}) },
      children: [],
      parentNode: null,
      clicks: 0,
      submittedWith: [],
      contains: (other) => {
        let cur = other;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      append: (...kids) => kids.forEach((k) => { k.parentNode = node; node.children.push(k); }),
      click: () => { node.clicks += 1; },
      requestSubmit: (btn) => { node.submittedWith.push(btn); },
      closest: (selector) => {
        const parts = selector.split(',').map((s) => s.trim());
        let cur = node;
        while (cur) {
          for (const sel of parts) {
            if (sel === 'form' && cur.tagName === 'FORM') return cur;
            if (sel === '[hidden]' && cur.hidden) return cur;
            if (sel === 'button' && cur.tagName === 'BUTTON') return cur;
            if (sel === 'summary' && cur.tagName === 'SUMMARY') return cur;
            if (sel === '[role="button"]' && cur.attrs.role === 'button') return cur;
            if (sel === 'a[href]' && cur.tagName === 'A' && cur.attrs.href != null) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll: (selector) => {
        const parts = selector.split(',').map((s) => s.trim());
        const out = [];
        const matches = (el) => parts.some((sel) => {
          if (sel === 'footer') return el.tagName === 'FOOTER';
          if (sel === '.dialog-actions') return el.className.includes('dialog-actions');
          if (sel === '.sim-dialog-footer') return el.className.includes('sim-dialog-footer');
          if (sel === '.mpp-dialog-footer') return el.className.includes('mpp-dialog-footer');
          if (sel === '.ctg-confirm-actions') return el.className.includes('ctg-confirm-actions');
          if (sel === 'button[type="submit"][value="confirm"]') return el.tagName === 'BUTTON' && el.type === 'submit' && el.value === 'confirm';
          if (sel === 'button[type="submit"]:not([value="cancel"])') return el.tagName === 'BUTTON' && el.type === 'submit' && el.value !== 'cancel';
          if (sel === 'input[type="submit"]') return el.tagName === 'INPUT' && el.type === 'submit';
          if (sel === 'button.primary-action') return el.tagName === 'BUTTON' && el.className.includes('primary-action');
          if (sel === 'button.primary-button') return el.tagName === 'BUTTON' && el.className.includes('primary-button');
          if (sel === 'button.sim-btn-primary') return el.tagName === 'BUTTON' && el.className.includes('sim-btn-primary');
          if (sel === 'button.mpp-btn-primary') return el.tagName === 'BUTTON' && el.className.includes('mpp-btn-primary');
          if (sel === 'button.sim-btn-accent') return el.tagName === 'BUTTON' && el.className.includes('sim-btn-accent');
          if (sel === '[data-close-dialog]') return 'data-close-dialog' in el.attrs;
          if (sel === '.table-modal-close') return el.className.includes('table-modal-close');
          return false;
        });
        const walk = (cur) => {
          for (const child of cur.children) {
            if (matches(child)) out.push(child);
            walk(child);
          }
        };
        walk(node);
        return out;
      }
    };
    return node;
  };

  // 1. Form modal: Enter on select/textarea submits the form, Shift+Enter does not
  const docListeners = [];
  let openDialogs = [];
  const doc = {
    activeElement: null,
    addEventListener: (type, fn) => { if (type === 'keydown') docListeners.push(fn); },
    querySelectorAll: (sel) => (sel === 'dialog[open]' ? openDialogs : [])
  };
  bindGlobalModalEnterConfirm(doc);
  bindGlobalModalEnterConfirm(doc); // idempotent
  assert.equal(docListeners.length, 1);
  const dispatchKey = (evt) => {
    const full = { preventDefault() { this.defaultPrevented = true; }, ...evt };
    docListeners[0](full);
    return full;
  };

  const formDialog = makeModalNode('dialog');
  const form = makeModalNode('form');
  const selectEl = makeModalNode('select');
  const textareaEl = makeModalNode('textarea');
  const cancelBtn = makeModalNode('button', { type: 'button' });
  const submitBtn = makeModalNode('button', { type: 'submit', className: 'primary-action' });
  submitBtn.form = form;
  form.append(selectEl, textareaEl, cancelBtn, submitBtn);
  formDialog.append(form);
  openDialogs = [formDialog];

  const enterSelect = dispatchKey({ key: 'Enter', target: selectEl });
  assert.equal(enterSelect.defaultPrevented, true);
  assert.equal(form.submittedWith.length, 1);
  assert.equal(form.submittedWith[0], submitBtn);

  const shiftEnterText = dispatchKey({ key: 'Enter', shiftKey: true, target: textareaEl });
  assert.equal(shiftEnterText.defaultPrevented, undefined);
  assert.equal(form.submittedWith.length, 1);

  const enterOnCancel = dispatchKey({ key: 'Enter', target: cancelBtn });
  assert.equal(enterOnCancel.defaultPrevented, undefined);
  assert.equal(form.submittedWith.length, 1);

  const ctrlS = dispatchKey({ key: 's', ctrlKey: true, target: textareaEl });
  assert.equal(ctrlS.defaultPrevented, true);
  assert.equal(form.submittedWith.length, 2);

  // Respects already defaultPrevented events (e.g. bulk-spreadsheet Enter)
  const alreadyHandled = dispatchKey({ key: 'Enter', target: selectEl, defaultPrevented: true });
  assert.equal(alreadyHandled.defaultPrevented, true);
  assert.equal(form.submittedWith.length, 2);

  // 2. confirmAction structure picks value="confirm" over value="cancel"
  const confirmDlg = makeModalNode('dialog');
  const confirmForm = makeModalNode('form');
  const cCancel = makeModalNode('button', { type: 'submit', value: 'cancel' });
  const cConfirm = makeModalNode('button', { type: 'submit', value: 'confirm' });
  confirmForm.append(cCancel, cConfirm);
  confirmDlg.append(confirmForm);
  assert.equal(findModalConfirmAction(confirmDlg, confirmForm).button, cConfirm);

  // 3. Non-form modal with disabled primary button does NOT fall back to Close
  const importDlg = makeModalNode('dialog');
  const footer = makeModalNode('div', { className: 'sim-dialog-footer' });
  const closeBtn = makeModalNode('button', { type: 'button', attrs: { 'data-close-dialog': '' } });
  const primaryImport = makeModalNode('button', { type: 'button', className: 'sim-btn sim-btn-primary', disabled: true });
  footer.append(closeBtn, primaryImport);
  importDlg.append(footer);
  openDialogs = [importDlg];
  const disabledEnter = dispatchKey({ key: 'Enter', target: importDlg });
  assert.equal(disabledEnter.defaultPrevented, true);
  assert.equal(closeBtn.clicks, 0);
  assert.equal(primaryImport.clicks, 0);

  primaryImport.disabled = false;
  assert.equal(confirmOpenModal(importDlg, importDlg), true);
  assert.equal(primaryImport.clicks, 1);

  // 4. Read-only modal (only close button) clicks close on Enter, except inside search input
  const roDlg = makeModalNode('dialog');
  const roSearch = makeModalNode('input', { type: 'search' });
  const roClose = makeModalNode('button', { type: 'button', attrs: { 'data-close-dialog': '' } });
  roDlg.append(roSearch, roClose);
  openDialogs = [roDlg];
  const searchEnter = dispatchKey({ key: 'Enter', target: roSearch });
  assert.equal(searchEnter.defaultPrevented, undefined);
  assert.equal(roClose.clicks, 0);
  const bodyEnter = dispatchKey({ key: 'Enter', target: roDlg });
  assert.equal(bodyEnter.defaultPrevented, true);
  assert.equal(roClose.clicks, 1);
});

test('maintenanceLegendEntries shows only activity types present in displayed items', async () => {
  const { maintenanceLegendEntries, renderMaintenanceLegend } = await import('../public/js/gantt-controls.mjs');

  assert.deepEqual(maintenanceLegendEntries([]), []);

  assert.deepEqual(
    maintenanceLegendEntries(['MPP1', 'C. PROG', 'BS', 'MPP1']).map(([label]) => label),
    ['MPP1', 'Manutenção corretiva programada', 'Ensaio de Black Start']
  );

  assert.deepEqual(
    maintenanceLegendEntries(['MPP2', 'HDF']).map(([label]) => label),
    ['MPP2', 'Outros tipos']
  );

  const prevDocument = global.document;
  global.document = {
    createElement: () => ({
      className: '',
      style: { setProperty: () => {} },
      setAttribute: () => {},
      append: () => {}
    })
  };
  try {
    let replaced = null;
    const container = {
      hidden: false,
      replaceChildren: (...items) => { replaced = items; }
    };
    renderMaintenanceLegend(container, []);
    assert.equal(container.hidden, true);
    assert.equal(replaced.length, 0);

    renderMaintenanceLegend(container, ['MPAIE', 'PRED']);
    assert.equal(container.hidden, false);
    assert.equal(replaced.length, 2);
  } finally {
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});

test('Gantt tooltips expose and render full activity description above observations', async () => {
  const { normalizeScenario, listScenarioVisibleMaintenances } = await modelPromise;
  const dados = await buildFixtureDados();
  dados.manutencoes_eventos[0].descricao_completa = 'Inspeção preventiva detalhada na envolvente e gerador';

  const scenario = normalizeScenario({
    id: 88,
    nome: 'Teste Tooltip Descrição Completa',
    plantId: 10,
    cod_ceg: 'UHE.TEST.001',
    mes_base: '2026-12',
    horizonte_meses: 12,
    id_referencia: 0.95,
    config: { incluirPlano: true, aplicarExpurgos: true },
    eventos: []
  }, dados);

  const visible = listScenarioVisibleMaintenances(dados, scenario, { includeOfficial: true });
  const evWithFullDesc = visible.find((item) => item.officialId === 501);
  const evWithoutFullDesc = visible.find((item) => item.officialId === 502);
  assert.ok(evWithFullDesc);
  assert.equal(evWithFullDesc.descricao_breve, 'MPP1 Oficial UG01');
  assert.equal(evWithFullDesc.descricao_completa, 'Inspeção preventiva detalhada na envolvente e gerador');
  assert.ok(evWithoutFullDesc);
  assert.equal(evWithoutFullDesc.descricao_breve, 'MOD Oficial UG02');
  assert.equal(evWithoutFullDesc.descricao_completa, '');

  const planningJs = fs.readFileSync(path.resolve(__dirname, '../public/js/planning.js'), 'utf8');
  const scenarioJs = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-scenario-planning.js'), 'utf8');
  const planningCss = fs.readFileSync(path.resolve(__dirname, '../public/css/planning.css'), 'utf8');

  for (const [src, descriptionLabel] of [
    [planningJs, 'Observações Gerais:'],
    [scenarioJs, 'Descrição completa:']
  ]) {
    const fnStart = src.indexOf('function ganttTooltipContent(');
    const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
    const fnBody = src.slice(fnStart, fnEnd > fnStart ? fnEnd : undefined);
    const descIdx = fnBody.indexOf('gantt-tip-desc');
    const obsIdx = fnBody.indexOf('gantt-tip-obs');
    assert.ok(descIdx > 0, 'expected .gantt-tip-desc in ganttTooltipContent');
    assert.ok(obsIdx > descIdx, 'expected .gantt-tip-desc before .gantt-tip-obs');
    assert.ok(fnBody.includes(descriptionLabel));
  }

  assert.ok(planningCss.includes('.gantt-tip-desc'));
});

test('Gantt colors for MPAIE and CORR match specification and default type filter unchecks only HDF', async () => {
  const {
    createMultiSelectFilter,
    isHdfMaintenanceType,
    maintenanceBarColor,
    maintenanceLegendEntries
  } = await import('../public/js/gantt-controls.mjs');

  assert.equal(maintenanceBarColor('MPAIE'), '#ED7D31');
  assert.equal(maintenanceBarColor('CORR'), '#8F4B00');
  assert.deepEqual(maintenanceLegendEntries(['MPAIE', 'CORR']), [
    ['Manutenção baseada na condição', '#ED7D31'],
    ['Manutenção corretiva não programada', '#8F4B00']
  ]);

  assert.equal(isHdfMaintenanceType('HDF'), true);
  assert.equal(isHdfMaintenanceType(' hdf '), true);
  assert.equal(isHdfMaintenanceType('MPP1'), false);

  // Minimal DOM stub for createMultiSelectFilter
  const prevDocument = global.document;
  const docListeners = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      textContent: '',
      checked: false,
      indeterminate: false,
      disabled: false,
      open: false,
      value: '',
      type: '',
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      addEventListener(ev, fn) {
        if (!this.listeners.has(ev)) this.listeners.set(ev, []);
        this.listeners.get(ev).push(fn);
      },
      append(...nodes) {
        for (const node of nodes) {
          this.children.push(node);
        }
        for (let i = 0; i < this.children.length; i += 1) {
          this.children[i].nextElementSibling = this.children[i + 1] || null;
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      contains() { return true; },
      focus() {},
      querySelectorAll(sel) {
        const res = [];
        const visit = (node) => {
          for (const child of node.children || []) {
            if (sel === 'input' && child.tagName === 'INPUT') res.push(child);
            else if (sel === 'input:checked' && child.tagName === 'INPUT' && child.checked) res.push(child);
            visit(child);
          }
        };
        visit(this);
        return res;
      }
    };
    return el;
  };
  const summary = makeEl('summary');
  const options = makeEl('div');
  const all = makeEl('input');
  all.type = 'checkbox';
  all.checked = true;
  const details = makeEl('details');
  details.querySelector = (sel) => {
    if (sel === 'summary') return summary;
    if (sel === '[role="group"]') return options;
    if (sel === 'input') return all;
    return null;
  };
  const container = {
    innerHTML: '',
    querySelector: (sel) => (sel === 'details' ? details : null)
  };
  global.document = {
    createElement: makeEl,
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    }
  };

  try {
    const filter = createMultiSelectFilter(container, 'type', () => {}, {
      selectAll: true,
      defaultUnchecked: (item) => isHdfMaintenanceType(item.code ?? item.id)
    });
    const types = [
      { id: 1, code: 'MPP1', label: 'MPP1 — Preventiva' },
      { id: 2, code: 'MPAIE', label: 'MPAIE — Condição' },
      { id: 3, code: 'HDF', label: 'HDF — Forçada' }
    ];
    filter.render(types);
    assert.deepEqual(filter.values(), ['1', '2']);
    assert.equal(all.checked, false);
    assert.equal(all.indeterminate, true);

    // User manually checks HDF and subsequent render preserves it
    options.querySelectorAll('input').find((inp) => inp.value === '3').checked = true;
    filter.render(types);
    assert.deepEqual(filter.values(), ['1', '2', '3']);
    assert.equal(all.checked, true);

    // Reset restores default (only HDF unchecked)
    filter.reset();
    filter.render(types);
    assert.deepEqual(filter.values(), ['1', '2']);
    assert.equal(all.checked, false);
    assert.equal(all.indeterminate, true);
  } finally {
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
});
