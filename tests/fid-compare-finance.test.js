'use strict';

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const { loadMigrations } = require('../backend/scripts/schemaMigrations');
const { upsertOrPromoteAjiCiclo } = require('../backend/repositories/fidFinancialRepository');

const ILS_CEG = 'UHE.PH.SP.001120-7.01';
const JUP_CEG = 'UHE.PH.SP.001282-3.01';
const CANOAS_I_CEG = 'UHE.PH.SP.000647-5.01';
const GARIBALDI_CEG = 'UHE.PH.SC.030415-8.01';

const finEnginePromise = import('../public/js/fid-financial-engine.mjs');
const cmpFinancePromise = import('../public/js/fid-compare-finance.mjs');

describe('Governança Financeira Exclusiva AjI (Ilha Solteira e Jupiá até 2047)', () => {
  test('migração 030 contém apenas tabelas AjI e projeção IPCA até 2047/48; migração 031 foi removida', async () => {
    const migrations = await loadMigrations();
    assert.ok(migrations.has('030'));
    assert.equal(migrations.has('031'), false);
    const m30 = migrations.get('030');
    assert.equal(m30.down, '030_create_fid_financial_ssot.down.sql');
    assert.match(m30.content, /dbo\.fin_aji_ciclos/);
    assert.match(m30.content, /dbo\.fin_auditoria_alteracoes/);
    assert.match(m30.content, /dbo\.fin_execucoes_snapshot/);
    assert.match(m30.content, /PROJETADO_IPCA/);
    assert.match(m30.content, /2047-07-01/);
    assert.doesNotMatch(m30.content, /fin_usinas_parametros|fin_mercado_gsf|fin_mercado_pld|fin_posicao_mensal|ons_taxa_teif_teip|fin_usinas_perfis_ccee|fin_repactuacao_gsf/);
  });

  test('promoção do ciclo AjI 2026/27 para HOMOLOGADO é bloqueada sem evidência oficial ANEEL e rejeita UHE não elegível', async () => {
    await assert.rejects(
      () => upsertOrPromoteAjiCiclo({
        cod_ceg: ILS_CEG,
        ciclo_inicio: '2026-07-01',
        gag_brl_ano: 464379322.27,
        status: 'HOMOLOGADO',
        fonte_gag_aji: 'FCST_CTG',
        ato_versao: 'Série CTG'
      }, { actor: 'admin@ctgbr.com.br' }),
      (err) => err.statusCode === 400 && /evidência oficial/i.test(err.message)
    );

    await assert.rejects(
      () => upsertOrPromoteAjiCiclo({
        cod_ceg: CANOAS_I_CEG,
        ciclo_inicio: '2026-07-01',
        gag_brl_ano: 100000000,
        status: 'PROJETADO_IPCA'
      }, { actor: 'admin@ctgbr.com.br' }),
      (err) => err.statusCode === 400 && /Ilha Solteira e Jupiá/i.test(err.message)
    );
  });
});

describe('Comparador de Cenários — Card de Variação Financeira AjI (Exclusivo ILS e JUP)', () => {
  test('Ilha Solteira: exibe impacto negativo vs cenário base, projeção acumulada AjI até 2047/48 com IPCA histórico e memória de cálculo', async () => {
    const fin = await finEnginePromise;
    const { evaluateComparisonFinance } = await cmpFinancePromise;

    const ajiCiclos = fin.ensureAjiCyclesToConcessionEnd(fin.AJI_REFERENCE_BASE_CYCLES);
    const dados = {
      usinas: [{ cod_ceg: ILS_CEG, usina: 'UHE Ilha Solteira' }],
      financeiro_ssot: {
        migrated: true,
        data_revision: 'SQL:2026-12-17',
        fim_concessao_ano: 2047,
        ipca_historico_anual: fin.DEFAULT_HISTORICAL_IPCA_RATE,
        aji_ciclos: ajiCiclos
      }
    };

    const baseItem = {
      key: 'official',
      visible: true,
      sc: { cod_ceg: ILS_CEG, nome: 'Plano Oficial' },
      slice: {
        rows: [
          { mes: '2025-12', id_verificado: 0.9588094503 },
          { mes: '2026-12', id_verificado: 0.9558094503 },
          { mes: '2046-12', id_verificado: 0.9558094503 }
        ]
      }
    };
    const worseItem = {
      key: 'sc:2',
      visible: true,
      sc: { cod_ceg: ILS_CEG, nome: 'Cenário Atraso MOD' },
      slice: {
        rows: [
          { mes: '2025-12', id_verificado: 0.9538094503 }, // -0,50 p.p. em 2026/27
          { mes: '2026-12', id_verificado: 0.9458094503 }, // -1,00 p.p. em 2027/28
          { mes: '2046-12', id_verificado: 0.9458094503 }  // -1,00 p.p. em 2047/48 (IPCA)
        ]
      }
    };

    const res = evaluateComparisonFinance({
      slicedItems: [baseItem, worseItem],
      baselineItem: baseItem,
      dados
    });

    assert.equal(res.visible, true);
    assert.equal(res.mode, 'AJI_COMPARE');
    assert.equal(res.tone, 'alert');
    assert.ok(res.deltaTotalBrl < 0);
    assert.equal(res.targetEval.cycles.length, 3);
    assert.equal(res.targetEval.cycles[2].ciclo_label, '2047/48');
    assert.equal(res.targetEval.cycles[2].status, 'PROJETADO_IPCA');
    assert.match(res.subText, /Projeção AjI até 2047\/48/);
    assert.match(res.subText, /IPCA/i);
    assert.match(res.tooltipHtml, /gantt-tip-head/);
    assert.match(res.tooltipHtml, /ROUND\(IDv − ID_ref, 4\) × GAG/);
    assert.match(res.tooltipHtml, /2026\/27/);
    assert.match(res.tooltipHtml, /2027\/28/);
    assert.match(res.tooltipHtml, /2047\/48/);
    assert.match(res.tooltipHtml, /IPCA/);
  });

  test('Demais usinas (Canoas I, Garibaldi) e seleção multi-usina ocultam o card financeiro (visible: false)', async () => {
    const { evaluateComparisonFinance } = await cmpFinancePromise;

    const dados = {
      financeiro_ssot: {
        migrated: true,
        data_revision: 'SQL:2026-12-17',
        fim_concessao_ano: 2047,
        aji_ciclos: []
      }
    };

    const canoasBase = {
      key: 'sc:1', visible: true, sc: { cod_ceg: CANOAS_I_CEG, nome: 'Base' },
      slice: { rows: [{ mes: '2027-01', id_verificado: 0.96, id_referencia: 0.94584 }] }
    };
    const canoasAlt = {
      key: 'sc:2', visible: true, sc: { cod_ceg: CANOAS_I_CEG, nome: 'Com Falha' },
      slice: { rows: [{ mes: '2027-01', id_verificado: 0.90, id_referencia: 0.94584 }] }
    };

    const canoasRes = evaluateComparisonFinance({ slicedItems: [canoasBase, canoasAlt], baselineItem: canoasBase, dados });
    assert.equal(canoasRes.visible, false);
    assert.equal(canoasRes.mode, 'HIDDEN');

    const garibaldiRes = evaluateComparisonFinance({
      slicedItems: [
        { key: 'sc:3', visible: true, sc: { cod_ceg: GARIBALDI_CEG, nome: 'Garibaldi' }, slice: { rows: [{ mes: '2027-01', id_verificado: 0.95 }] } }
      ],
      dados
    });
    assert.equal(garibaldiRes.visible, false);
    assert.equal(garibaldiRes.mode, 'HIDDEN');

    // Múltiplas UHEs mesmo incluindo Ilha Solteira e Jupiá -> card oculto
    const multi = evaluateComparisonFinance({
      slicedItems: [
        { key: 'sc:ils', visible: true, sc: { cod_ceg: ILS_CEG, nome: 'ILS' }, slice: { rows: [{ mes: '2026-12', id_verificado: 0.95 }] } },
        { key: 'sc:jup', visible: true, sc: { cod_ceg: JUP_CEG, nome: 'JUP' }, slice: { rows: [{ mes: '2026-12', id_verificado: 0.93 }] } }
      ],
      dados
    });
    assert.equal(multi.visible, false);
    assert.equal(multi.mode, 'HIDDEN');
  });
});
