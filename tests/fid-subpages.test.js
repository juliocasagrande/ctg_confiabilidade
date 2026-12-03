const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');
const { PAGE_APPLICATIONS, authorizePage } = require('../backend/services/authorizationService');

const enginePromise = import('../public/js/fid-engine.mjs');
const modelPromise = import('../public/js/fid-scenario-model.mjs');
const ganttDragPromise = import('../public/js/gantt-drag.mjs');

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
  assert.equal(PAGE_APPLICATIONS['/fid-compare.html'], 'PLANEJAMENTO');
  assert.equal(PAGE_APPLICATIONS['/fid-scenario-planning.html'], 'PLANEJAMENTO');
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-compare.html'),
    { statusCode: 403 }
  );
  await assert.rejects(
    () => authorizePage({ id: 9999999, admin: false }, '/fid-scenario-planning.html'),
    { statusCode: 403 }
  );
  await authorizePage({ id: 1, admin: true }, '/fid-compare.html');
  await authorizePage({ id: 1, admin: true }, '/fid-scenario-planning.html');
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
