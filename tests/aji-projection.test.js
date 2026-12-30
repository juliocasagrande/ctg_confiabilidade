'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { describe, test } = require('node:test');

const root = path.resolve(__dirname, '..');
const modelPromise = import('../public/js/aji-projection-model.mjs');

function loadModule(file, requireStub) {
  const context = { module: { exports: {} }, require: requireStub };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  return context.module.exports;
}

describe('Projeção de AjI — Menu Desempenho, Layout, CSP e RBAC', () => {
  test('sidebar, layout colapsável, card único de gráficos, tabela única e exportação PNG sem badges', () => {
    const sidebar = fs.readFileSync(path.join(root, 'public/js/sidebar.mjs'), 'utf8');
    const forecastHtml = fs.readFileSync(path.join(root, 'public/forecast.html'), 'utf8');
    const ajiHtml = fs.readFileSync(path.join(root, 'public/aji-projection.html'), 'utf8');
    const ajiJs = fs.readFileSync(path.join(root, 'public/js/aji-projection.js'), 'utf8');
    const authSession = fs.readFileSync(path.join(root, 'public/js/auth-session.js'), 'utf8');

    const icons = new Set(
      fs.readdirSync(path.join(root, 'public/assets/icons'))
        .filter((f) => f.endsWith('.svg'))
        .map((f) => f.replace(/\.svg$/i, ''))
    );

    assert.match(sidebar, /id="performance-menu-toggle"[^>]*title="Desempenho"[^>]*>[^]*?<span>Desempenho<\/span>/);
    const submenuMatch = sidebar.match(/id="performance-nav-submenu"[^>]*>([\s\S]*?)<\/div>/);
    assert.ok(submenuMatch, 'Submenu performance-nav-submenu deve existir na sidebar');
    assert.match(submenuMatch[1], /href="\/forecast\.html"[\s\S]*?<span>Disponibilidade<\/span>/);
    assert.match(submenuMatch[1], /href="\/aji-projection\.html"[\s\S]*?<span>Projeção de AjI<\/span>/);
    assert.doesNotMatch(sidebar, /Desempenho - Forecast/);

    assert.match(forecastHtml, /<h1>Disponibilidade<\/h1>/);
    assert.match(ajiHtml, /<h1>Projeção de AjI<\/h1>/);

    // 1. Sem botões Disponibilidade/Comparador no cabeçalho
    const headerBlock = ajiHtml.match(/<header[^>]*>[\s\S]*?<\/header>/)[0];
    assert.doesNotMatch(headerBlock, /href="\/forecast\.html"|href="\/fid-compare\.html"/);

    // 2. Filtros colapsáveis (padrão <details> do Simulador ID) + comparação 2 cenários + sem período rápido/IPCA futuro
    assert.match(ajiHtml, /<details[^>]*class="[^"]*sim-filters-panel[^"]*"[^>]*id="aji-filters-card"[^>]*open/);
    assert.ok(ajiHtml.includes('class="sim-filters-summary"'));
    assert.ok(ajiHtml.includes('id="aji-filters-body"'));
    assert.ok(ajiHtml.includes('id="aji-scenarios-count-hint"'));
    assert.ok(ajiHtml.includes('id="aji-scenario-primary"'));
    assert.ok(ajiHtml.includes('id="aji-scenario-compare"'));
    assert.equal(ajiHtml.includes('id="aji-period-presets"'), false);
    assert.equal(ajiHtml.includes('id="aji-bulk-ipca"'), false);
    assert.match(ajiJs, /\/api\/fid-simulator\/scenarios/);

    // 3. Card único de gráfico com as 6 opções no toggle
    for (const metric of ['aji_annual', 'aji_cumulative', 'idv', 'gag', 'ipca_gag', 'delta_base']) {
      assert.ok(ajiHtml.includes(`data-metric="${metric}"`), `Opção ausente no toggle do gráfico: ${metric}`);
    }
    assert.equal(ajiHtml.includes('id="chart-aji-secondary"'), false);

    // 4. Tabela única e exportação PNG omitindo badges (.aji-tag)
    assert.ok(ajiHtml.includes('id="aji-projection-table"'));
    assert.equal(ajiHtml.includes('id="aji-ipca-factors-table"'), false);
    assert.ok(ajiHtml.includes('id="btn-aji-main-chart-png"'));
    assert.ok(ajiHtml.includes('id="btn-aji-table-png"'));
    assert.match(ajiJs, /omitSelectors:\s*\['\.aji-cell-suffix',\s*'\.aji-tag'\]/);

    // 5. CSP e ícones locais
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(ajiHtml), 'aji-projection.html não deve ter script inline (CSP)');
    assert.ok(!/\son[a-z]+\s*=/i.test(ajiHtml), 'aji-projection.html não deve ter handlers inline (CSP)');
    for (const m of (ajiHtml + sidebar).matchAll(/data-local-icon="([^"]+)"/g)) {
      assert.ok(icons.has(m[1]), `Ícone local inexistente: ${m[1]}`);
    }
    assert.ok(authSession.includes('/aji-projection.html'));
  });

  test('authorizationService e dashboardController repassam authUser corretamente em /api/aji-projection/scenarios', async () => {
    let permissions = [];
    const accessSvc = loadModule('backend/services/authorizationService.js', () => ({
      listUserPermissions: async () => permissions
    }));

    const user = { id: '2001', admin: false };
    await assert.rejects(() => accessSvc.authorizePage(user, '/aji-projection.html'), { statusCode: 403 });

    permissions = [{ application: 'ENGENHARIA', module: 'DESEMPENHO_PROJECAO_AJI', plantId: 1, permission: 'VISUALIZAR' }];
    await accessSvc.authorizePage(user, '/aji-projection.html');

    permissions = [{ application: 'ENGENHARIA', module: 'DESEMPENHO_PROJECAO_AJI', plantId: 2, permission: 'VISUALIZAR' }];
    await accessSvc.authorizePage(user, '/aji-projection.html');

    const calls = [];
    const dependencies = {
      '../services/authorizationService': accessSvc,
      '../repositories/fidSimulatorRepository': {
        getFidSimulatorData: async ({ allowedPlantIds }) => ({ allowedPlantIds, usinas: [], financeiro_ssot: { aji_ciclos: [] } }),
        listScenarios: async (opts) => {
          calls.push({ fn: 'listScenarios', opts });
          assert.equal(opts.authUser?.id, '2001');
          return { items: [{ id: 7, nome: 'Cenário Teste', cod_ceg: 'UHE.PH.SP.001120-7.01' }], total: 1 };
        },
        getScenarioById: async (id, opts) => {
          calls.push({ fn: 'getScenarioById', id, opts });
          assert.equal(opts.authUser?.id, '2001');
          return { id, nome: 'Cenário Teste' };
        }
      },
      './fidController': { FID_APP: 'ENGENHARIA', FID_MODULE: 'SIMULADOR_FID', handleFidRequest: async () => false },
      './ugRealtimeController': { FATOR_UG_APP: 'ENGENHARIA', FATOR_UG_MODULE: 'FATOR_UTILIZACAO_UGS', handleUgRealtimeRequest: async () => false }
    };
    const { handleApiRequest } = loadModule('backend/controllers/dashboardController.js', (name) => dependencies[name] || {});

    async function callApi(pathname) {
      let result;
      const handled = await handleApiRequest(
        { method: 'GET', auth: user },
        {},
        new URL(`http://localhost${pathname}`),
        (_res, status, body) => {
          assert.equal(status, 200);
          result = body;
        }
      );
      assert.equal(handled, true);
      return result;
    }

    const dataRes = await callApi('/api/aji-projection/data');
    assert.deepEqual([...dataRes.allowedPlantIds], [2]);
    const listRes = await callApi('/api/aji-projection/scenarios');
    assert.equal(listRes.total, 1);
    assert.equal(listRes.items.length, 1);
    assert.equal(listRes.items[0].id, 7);
    const detailRes = await callApi('/api/aji-projection/scenarios/7');
    assert.equal(detailRes.item.id, 7);

    permissions = [];
    await assert.rejects(() => callApi('/api/aji-projection/data'), { statusCode: 403 });
  });
});

describe('Projeção de AjI — Modelo Interativo (Comparação 2 Cenários, Cascata IPCA, IDv e PNG)', () => {
  test('compara 2 cenários da mesma usina, propaga IPCA em cascata e recalcula AjI ao editar IDv', async () => {
    const modelMod = await modelPromise;

    const scenACutoffs = new Map([['2026-12', 0.96], ['2027-12', 0.95]]);
    const scenBCutoffs = new Map([['2026-12', 0.94], ['2027-12', 0.94]]);

    const compared = modelMod.buildAjiProjectionModel({
      ilsScenarioCutoffs: scenACutoffs,
      ilsBaseCutoffs: scenBCutoffs,
      useSimGagForBase: true
    });
    const r2027 = compared.rows.find((r) => r.cicloLabel === '2027/28');
    assert.equal(r2027.ils.idv, 0.96);
    assert.equal(r2027.ils.baseIdv, 0.94);
    assert.ok(r2027.ils.deltaBrl > 0);
    // +2,00 p.p. * GAG 2027/28 (480.853.638,07) = +9.617.072,76
    assert.equal(r2027.ils.deltaBrl, 9617072.76);

    // Edição de IPCA em 2032/33 para 8,00% propaga GAG em cascata para 2032/33..2047/48
    const base = modelMod.buildAjiProjectionModel();
    const edited = modelMod.buildAjiProjectionModel({
      ipcaOverrides: { '2032/33': 0.08 },
      idOverridesIls: { '2032/33': 0.96 }
    });
    const r2031Base = base.rows.find((r) => r.cicloLabel === '2031/32');
    const r2032Edit = edited.rows.find((r) => r.cicloLabel === '2032/33');
    const r2033Base = base.rows.find((r) => r.cicloLabel === '2033/34');
    const r2033Edit = edited.rows.find((r) => r.cicloLabel === '2033/34');

    assert.equal(r2032Edit.ils.gagBrl, Number((r2031Base.ils.gagBrl * 1.08).toFixed(2)));
    assert.ok(r2033Edit.ils.gagBrl > r2033Base.ils.gagBrl);
    assert.equal(r2032Edit.ils.fatorAji, 0.0642);
    assert.equal(r2032Edit.ils.ajiBrl, Number((r2032Edit.ils.gagBrl * 0.0642).toFixed(2)));

    // Nomes PNG padronizados
    const pngName = modelMod.buildAjiPngFilename({
      prefix: 'Tabela_Projecao_AjI',
      scope: 'ils',
      metricLabel: 'Ciclos',
      startCycle: '2026/27',
      endCycle: '2047/48',
      hasEdits: false
    });
    assert.equal(pngName, 'Tabela_Projecao_AjI_Ilha_Solteira_Ciclos_2026-27_a_2047-48.png');
  });

  test('readCache.delete invalida entrada e evita cache negativo de falha SQL transitória', async () => {
    const { createReadCache } = require('../backend/services/readCache');
    const cache = createReadCache({ ttlMs: 60000, maxEntries: 8 });
    let calls = 0;
    const first = await cache.get('k', async () => ({ ok: false, attempt: ++calls }));
    assert.equal(first.attempt, 1);
    cache.delete('k');
    const second = await cache.get('k', async () => ({ ok: true, attempt: ++calls }));
    assert.equal(second.attempt, 2);
    assert.equal(second.ok, true);
  });
});
