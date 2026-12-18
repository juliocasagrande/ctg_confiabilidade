'use strict';

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const ExcelJS = require('exceljs');

const { parseFinancialWorkbookBuffer } = require('../backend/services/fidFinancialImportService');
const { upsertOrPromoteAjiCiclo } = require('../backend/repositories/fidFinancialRepository');
const { handleFidFinancialRequest } = require('../backend/controllers/fidFinancialController');
const { fidDataCache } = require('../backend/services/readCache');
const { loadMigrations } = require('../backend/scripts/schemaMigrations');

const ILS_CEG = 'UHE.PH.SP.001120-7.01';
const JUP_CEG = 'UHE.PH.SP.001282-3.01';
const ROS_CEG = 'UHE.PH.SP.002555-0.01';
const GAR_CEG = 'UHE.PH.SC.030415-8.01';

const SEED_AJI = [
  [ILS_CEG, '2019-07-01', '2020-06-30', '2018-12-31', 316424737.53, 0, 0, 'HOMOLOGADO_CARENCIA', 0.03366],
  [JUP_CEG, '2019-07-01', '2020-06-30', '2018-12-31', 136741897.38, 0, 0, 'HOMOLOGADO_CARENCIA', 0.03366],
  [ILS_CEG, '2020-07-01', '2021-06-30', '2019-12-31', 323172233.64, 13734819.93, 0.0425, 'HISTORICO_CORP', 0.02132],
  [JUP_CEG, '2020-07-01', '2021-06-30', '2019-12-31', 139657805.37, 2709361.42, 0.0194, 'HISTORICO_CORP', 0.02132],
  [ILS_CEG, '2021-07-01', '2022-06-30', '2020-12-31', 350147653.86, 16737057.85, 0.0478, 'HISTORICO_CORP', 0.08347],
  [JUP_CEG, '2021-07-01', '2022-06-30', '2020-12-31', 151315143.45, 2784198.64, 0.0184, 'HISTORICO_CORP', 0.08347],
  [ILS_CEG, '2022-07-01', '2023-06-30', '2021-12-31', 391769248.97, 22644262.59, 0.0578, 'HISTORICO_CORP', 0.11887],
  [JUP_CEG, '2022-07-01', '2023-06-30', '2021-12-31', 169301777.28, 2658037.90, 0.0157, 'HISTORICO_CORP', 0.11887],
  [ILS_CEG, '2023-07-01', '2024-06-30', '2022-12-31', 404154930.75, 24653450.78, 0.0610, 'HISTORICO_CORP', 0.03161],
  [JUP_CEG, '2023-07-01', '2024-06-30', '2022-12-31', 174654208.44, 6724187.02, 0.0385, 'HISTORICO_CORP', 0.03161],
  [ILS_CEG, '2024-07-01', '2025-06-30', '2023-12-31', 421241224.53, 24811108.12, 0.0589, 'HISTORICO_CORP', 0.04116],
  [JUP_CEG, '2024-07-01', '2025-06-30', '2023-12-31', 182037993.44, 5916234.79, 0.0325, 'HISTORICO_CORP', 0.04116],
  [ILS_CEG, '2025-07-01', '2026-06-30', '2024-12-31', 443783044.00, 25428768.42, 0.0573, 'HOMOLOGADO', 0.03348],
  [JUP_CEG, '2025-07-01', '2026-06-30', '2024-12-31', 191779365.72, 4525993.03, 0.0236, 'HOMOLOGADO', 0.03348],
  [ILS_CEG, '2026-07-01', '2027-06-30', '2025-12-31', 464379322.27, 29255897.30, 0.0630, 'HOMOLOGADO_CORP', 0.04389],
  [JUP_CEG, '2026-07-01', '2027-06-30', '2025-12-31', 200679978.84, 6782983.28, 0.0338, 'HOMOLOGADO_CORP', 0.04389],
  [ILS_CEG, '2027-07-01', '2028-06-30', '2026-12-31', 480853638.07, 28851218.28, 0.0600, 'PROJETADO_FCST', 0.03548],
  [JUP_CEG, '2027-07-01', '2028-06-30', '2026-12-31', 207799299.59, 7252195.56, 0.0349, 'PROJETADO_FCST', 0.03548],
  [ILS_CEG, '2028-07-01', '2029-06-30', '2027-12-31', 498956299.82, 27991448.42, 0.0561, 'PROJETADO_FCST', 0.03765],
  [JUP_CEG, '2028-07-01', '2029-06-30', '2027-12-31', 215622304.63, 5800239.99, 0.0269, 'PROJETADO_FCST', 0.03765],
  [ILS_CEG, '2029-07-01', '2030-06-30', '2028-12-31', 517734744.54, 30960537.72, 0.0598, 'PROJETADO_FCST', 0.03764],
  [JUP_CEG, '2029-07-01', '2030-06-30', '2028-12-31', 223737347.03, 6421261.86, 0.0287, 'PROJETADO_FCST', 0.03764],
  [ILS_CEG, '2030-07-01', '2031-06-30', '2029-12-31', 536634787.39, 34559280.31, 0.0644, 'PROJETADO_FCST', 0.03651],
  [JUP_CEG, '2030-07-01', '2031-06-30', '2029-12-31', 231904937.65, 9438530.96, 0.0407, 'PROJETADO_FCST', 0.03651],
  [ILS_CEG, '2031-07-01', '2032-06-30', '2030-12-31', 556224781.27, 36210233.26, 0.0651, 'PROJETADO_FCST', 0.03651],
  [JUP_CEG, '2031-07-01', '2032-06-30', '2030-12-31', 240370688.32, 10432087.87, 0.0434, 'PROJETADO_FCST', 0.03651]
];

let cachedFixtureBuffer = null;
async function getSeedFixtureBuffer() {
  if (cachedFixtureBuffer) return cachedFixtureBuffer;
  const wb = new ExcelJS.Workbook();
  const wsA = wb.addWorksheet('AjI_Ciclos');
  wsA.addRow(['cod_ceg', 'ciclo_inicio', 'ciclo_fim', 'corte_idv', 'teif_ref_aji', 'ip_ref_aji', 'gag_brl_ano', 'aji_referencia_brl', 'fator_aji_esperado', 'status', 'ipca_tabela_ref']);
  for (const [ceg, ini, fim, corte, gag, aji, fat, st, ipca] of SEED_AJI) {
    wsA.addRow([ceg, ini, fim, corte, 0.02533, 0.08091, gag, aji, fat, st, ipca]);
  }
  cachedFixtureBuffer = Buffer.from(await wb.xlsx.writeBuffer());
  return cachedFixtureBuffer;
}

const finEnginePromise = import('../public/js/fid-financial-engine.mjs');
const stocInputPromise = import('../public/js/fid-stochastic-input.mjs');
const stocEnginePromise = import('../public/js/fid-stochastic-engine.mjs');
const optimizerPromise = import('../public/js/fid-calendar-optimizer-model.mjs');
const exportPromise = import('../public/js/fid-scenario-export.mjs');

describe('1. Elegibilidade de AjI e Reconciliação Oficial/Histórica (2019/20–2031/32)', () => {
  test('apenas Ilha Solteira e Jupiá são elegíveis ao AjI; demais usinas retornam NA mesmo com override manual', async () => {
    const fin = await finEnginePromise;
    const { plantAssumptions } = await stocInputPromise;
    const buffer = await getSeedFixtureBuffer();
    const parsed = await parseFinancialWorkbookBuffer(buffer);
    assert.equal(parsed.valid, true);
    assert.equal(parsed.data.ajiCiclos.length, 26);

    const testCegs = [
      ILS_CEG,
      JUP_CEG,
      ROS_CEG,
      GAR_CEG,
      'UHE.PH.SP.000647-5.01',
      'UHE.PH.SP.000657-2.01'
    ];
    for (const ceg of testCegs) {
      const res = fin.calculateAjiCycle({
        cod_ceg: ceg,
        idv: 0.95,
        corte_mes: '2024-12',
        ciclo: {
          ciclo_inicio: '2025-07-01',
          ciclo_fim: '2026-06-30',
          corte_idv: '2024-12-31',
          teif_ref_aji: 0.02533,
          ip_ref_aji: 0.08091,
          gag_brl_ano: 100000000,
          status: 'HOMOLOGADO'
        }
      });
      if (ceg === ILS_CEG || ceg === JUP_CEG) {
        assert.equal(res.elegivel, true);
        assert.equal(res.codigo, 'OK');
      } else {
        assert.equal(res.elegivel, false);
        assert.equal(res.codigo, 'NA');
        assert.equal(res.aji_brl, null);
      }
    }

    // Override manual em Rosana jamais habilita AjI
    const rosanaOverride = plantAssumptions(
      { cod_ceg: ROS_CEG, usina: 'Rosana' },
      { ROSANA: { aplica_aji: true, mes_corte_aji: 12 } }
    );
    assert.equal(rosanaOverride.aplica_aji, false);
    assert.equal(rosanaOverride.aji_ciclos.length, 0);
    assert.equal(fin.calculateAjiCycle({ cod_ceg: rosanaOverride.cod_ceg, aplica_aji: rosanaOverride.aplica_aji, idv: 0.95 }).codigo, 'NA');
  });

  test('reconcilia 24/24 ciclos reais (2020/21–2031/32), carência 2019/20, sem teto +2,5% e soma arredondada em centavos', async () => {
    const fin = await finEnginePromise;
    const buffer = await getSeedFixtureBuffer();
    const parsed = await parseFinancialWorkbookBuffer(buffer);
    assert.equal(parsed.data.ajiCiclos.length, 26);

    // IDv exatamente igual a ID_ref_AjI -> fator 0,0000 -> AjI R$ 0,00
    const zeroCase = fin.calculateAjiCycle({
      cod_ceg: ILS_CEG,
      idv: 0.8958094503,
      ciclo: parsed.data.ajiCiclos.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2025-07-01')
    });
    assert.equal(zeroCase.fator_aji, 0);
    assert.equal(zeroCase.aji_brl, 0);

    // Ciclo 2019/20 (HOMOLOGADO_CARENCIA) -> R$ 0,00
    const carenciaIls = fin.calculateAjiCycle({
      cod_ceg: ILS_CEG,
      idv: 0.94,
      ciclo: parsed.data.ajiCiclos.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2019-07-01')
    });
    assert.equal(carenciaIls.status, 'HOMOLOGADO_CARENCIA');
    assert.equal(carenciaIls.aji_brl, 0);

    // Ciclo 2020/21 (HISTORICO_CORP): ILS fator 4,25% (> 2,5%) -> R$ 13.734.819,93
    const c2020Ils = parsed.data.ajiCiclos.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2020-07-01');
    const r2020Ils = fin.calculateAjiCycle({
      cod_ceg: ILS_CEG,
      idv: fin.DEFAULT_ID_REF_AJI + 0.0425,
      ciclo: c2020Ils
    });
    assert.equal(r2020Ils.fator_aji, 0.0425);
    assert.equal(r2020Ils.aji_brl, 13734819.93);

    // Ciclo 2025/26 (HOMOLOGADO, corte dez/2024)
    const c2025Ils = parsed.data.ajiCiclos.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2025-07-01');
    const c2025Jup = parsed.data.ajiCiclos.find((c) => c.cod_ceg === JUP_CEG && c.ciclo_inicio === '2025-07-01');
    const r2025Ils = fin.calculateAjiCycle({ cod_ceg: ILS_CEG, idv: 0.9531094503, ciclo: c2025Ils });
    const r2025Jup = fin.calculateAjiCycle({ cod_ceg: JUP_CEG, idv: 0.9194094503, ciclo: c2025Jup });
    assert.equal(r2025Ils.fator_aji, 0.0573);
    assert.equal(r2025Ils.aji_brl, 25428768.42);
    assert.equal(r2025Jup.fator_aji, 0.0236);
    assert.equal(r2025Jup.aji_brl, 4525993.03);
    assert.equal(fin.aggregateAjiTotals([r2025Ils, r2025Jup]).total_aji_brl, 29954761.45);

    // Ciclo 2026/27 (HOMOLOGADO_CORP, corte dez/2025)
    const c2026Ils = parsed.data.ajiCiclos.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2026-07-01');
    const c2026Jup = parsed.data.ajiCiclos.find((c) => c.cod_ceg === JUP_CEG && c.ciclo_inicio === '2026-07-01');
    const r2026Ils = fin.calculateAjiCycle({ cod_ceg: ILS_CEG, idv: 0.9588094503, ciclo: c2026Ils });
    const r2026Jup = fin.calculateAjiCycle({ cod_ceg: JUP_CEG, idv: 0.9296094503, ciclo: c2026Jup });
    assert.equal(r2026Ils.fator_aji, 0.063);
    assert.equal(r2026Ils.aji_brl, 29255897.3);
    assert.equal(r2026Jup.fator_aji, 0.0338);
    assert.equal(r2026Jup.aji_brl, 6782983.28);
    assert.equal(fin.aggregateAjiTotals([r2026Ils, r2026Jup]).total_aji_brl, 36038880.58);

    // Todos os 24 registros ativos (2020/21 a 2031/32) batem com diferença R$ 0,00
    const activeCycles = parsed.data.ajiCiclos.filter((c) => c.status !== 'HOMOLOGADO_CARENCIA');
    assert.equal(activeCycles.length, 24);
    for (const c of activeCycles) {
      const idvInferido = fin.calculateIdRefAji(c.teif_ref_aji, c.ip_ref_aji) + c.fator_aji_esperado;
      const calc = fin.calculateAjiCycle({ cod_ceg: c.cod_ceg, idv: idvInferido, ciclo: c, fator_precisao: 4 });
      assert.equal(calc.aji_brl, c.aji_referencia_brl, `Divergência no ciclo ${c.cod_ceg} ${c.ciclo_inicio}`);
    }
  });
});

describe('2. Versionamento no Banco (CRUD), Auditoria, Cache e Autorização', () => {
  test('promover ciclo de PROJETADO_FCST para HOMOLOGADO versiona registro, grava auditoria e invalida cache', async () => {
    const fin = await finEnginePromise;
    const auditLogs = [];
    let deactivatedOld = false;
    let insertedRow = null;

    const fakePool = {
      transaction() {
        return {
          on() {},
          async begin() {},
          async commit() {},
          async rollback() {},
          request() {
            const params = {};
            return {
              input(name, _type, value) { params[name] = value; return this; },
              async query(sqlText) {
                if (sqlText.includes('SELECT TOP 1 *')) {
                  return {
                    recordset: [{
                      id: 10,
                      cod_ceg: ILS_CEG,
                      ciclo_inicio: '2027-07-01',
                      ciclo_fim: '2028-06-30',
                      corte_idv: '2026-12-31',
                      teif_ref_aji: 0.02533,
                      ip_ref_aji: 0.08091,
                      gag_brl_ano: 480853638.07,
                      status: 'PROJETADO_FCST',
                      fonte_gag_aji: 'FCST_CTG',
                      ato_versao: 'Fcst 1&11',
                      versao: 1,
                      is_ativo: 1
                    }]
                  };
                }
                if (sqlText.includes('UPDATE dbo.fin_aji_ciclos')) {
                  deactivatedOld = true;
                  return { recordset: [] };
                }
                if (sqlText.includes('INSERT INTO dbo.fin_aji_ciclos')) {
                  insertedRow = { id: 11, ...params, is_ativo: 1, updated_at: new Date().toISOString() };
                  return { recordset: [insertedRow] };
                }
                if (sqlText.includes('INSERT INTO dbo.fin_auditoria_alteracoes')) {
                  auditLogs.push({ ...params });
                  return { recordset: [] };
                }
                return { recordset: [] };
              }
            };
          }
        };
      }
    };

    let cacheLoadCount = 0;
    await fidDataCache.get('test-financial-cache', async () => { cacheLoadCount++; return 'old'; });
    assert.equal(cacheLoadCount, 1);

    const promoted = await upsertOrPromoteAjiCiclo({
      cod_ceg: ILS_CEG,
      ciclo_inicio: '2027-07-01',
      gag_brl_ano: 490000000.00,
      status: 'HOMOLOGADO',
      fonte_gag_aji: 'REH_2027',
      ato_versao: 'REH 9.999/2027'
    }, { pool: fakePool, actor: 'auditor@ctgbr.com.br', motivo: 'Publicação REH 2027' });

    assert.equal(deactivatedOld, true);
    assert.equal(promoted.versao, 2);
    assert.equal(promoted.is_ativo, true);
    assert.equal(promoted.status, 'HOMOLOGADO');
    assert.equal(promoted.gag_brl_ano, 490000000);

    const auditedFields = auditLogs.map((l) => l.campo);
    assert.ok(auditedFields.includes('status'));
    assert.ok(auditedFields.includes('gag_brl_ano'));
    assert.ok(auditedFields.includes('ato_versao'));

    await fidDataCache.get('test-financial-cache', async () => { cacheLoadCount++; return 'new'; });
    assert.equal(cacheLoadCount, 2);

    const res = fin.calculateAjiCycle({ cod_ceg: ILS_CEG, idv: fin.DEFAULT_ID_REF_AJI + 0.06, ciclo: promoted });
    assert.equal(res.flag_projetado, false);
    assert.equal(res.aji_brl, 29400000);
  });

  test('endpoints financeiros restringem mutação a admin e não expõem rotas MRE/mercado/posições', async () => {
    const sendJsonCalls = [];
    const sendJson = (_res, status, body) => sendJsonCalls.push({ status, body });

    // Rotas não-AjI foram removidas e retornam false (não tratadas)
    for (const removedPath of ['/api/fid-simulator/financial/posicoes', '/api/fid-simulator/financial/usinas', '/api/fid-simulator/financial/mercado/gsf', '/api/fid-simulator/financial/mercado/pld']) {
      const handled = await handleFidFinancialRequest(
        { method: 'GET', auth: { id: 1 } },
        {},
        new URL(`http://localhost${removedPath}`),
        sendJson,
        { admin: true, permissions: [] },
        'ENGENHARIA'
      );
      assert.equal(handled, false, `Rota removida ainda respondendo: ${removedPath}`);
    }

    // Usuário não admin não pode promover ciclo AjI
    await assert.rejects(
      () => handleFidFinancialRequest(
        { method: 'PUT', auth: { id: 99 } },
        {},
        new URL('http://localhost/api/fid-simulator/financial/aji-ciclos'),
        sendJson,
        { admin: false, permissions: [] },
        'ENGENHARIA'
      ),
      (err) => err.statusCode === 403
    );

    const migrations = await loadMigrations();
    assert.ok(migrations.has('030'));
    assert.equal(migrations.get('030').down, '030_create_fid_financial_ssot.down.sql');
  });
});

describe('3. Otimizador Multi-Ciclo com GAGs Distintos do Banco e Projeção IPCA até 2047', () => {
  test('calcula GAG_ciclo x fator_ciclo individualmente para 2025/26, 2026/27 e 2027/28 antes de somar receitas', async () => {
    const { optimizeCalendar } = await optimizerPromise;
    const { default: loadHighs } = await import('highs');
    const highs = await loadHighs();

    const buffer = await getSeedFixtureBuffer();
    const parsed = await parseFinancialWorkbookBuffer(buffer);
    const ilsCycles = parsed.data.ajiCiclos.filter((c) => c.cod_ceg === ILS_CEG);

    const plant = { cod_ceg: ILS_CEG, usina: 'Ilha Solteira' };
    const data = {
      ugs: [{ cod_ceg: ILS_CEG, ug: 1, potencia_mw: 170 }],
      horas: [{ cod_ceg: ILS_CEG, ug: 1, data: '2024-11-01', HP: 720, HDP: 20 }]
    };
    const config = {
      cod_ceg: ILS_CEG,
      aplica_aji: true,
      teif_ref: 0.01591,
      ip_ref: 0.03707,
      mes_corte_aji: 12,
      aji_ciclos: ilsCycles,
      fator_precisao: 4
    };
    const result = optimizeCalendar(highs, {
      data, plant, config, catalog: [], horizonEnd: '2026-12'
    }, { cutMonth: 12 });

    assert.equal(result.financialSummary.elegivel_aji, true);
    assert.equal(result.financialSummary.objetivo_tipo, 'FINANCEIRO_AJI');
    assert.equal(result.cuts.length, 3);
    assert.deepEqual(result.cuts.map((c) => c.ciclo_label), ['2025/26', '2026/27', '2027/28']);
    assert.deepEqual(
      result.cuts.map((c) => c.gag_brl_ano),
      [443783044, 464379322.27, 480853638.07]
    );
    assert.equal(result.cuts[2].flag_projetado, true);
    const manualSum = Number(result.cuts.reduce((s, c) => s + c.ajiOriginalBrl, 0).toFixed(2));
    assert.equal(result.financialSummary.totalOriginalBrl, manualSum);
  });
});

describe('4. Projeção Histórica IPCA até o Final da Concessão (2047) e Fórmula ΔID × GAG', () => {
  test('projeta GAG de Ilha Solteira e Jupiá até 2047/48 com taxa geométrica histórica do IPCA', async () => {
    const fin = await finEnginePromise;

    const ipcaRate = fin.computeHistoricalIpcaRate(fin.AJI_REFERENCE_BASE_CYCLES);
    assert.equal(ipcaRate, fin.DEFAULT_HISTORICAL_IPCA_RATE);
    assert.ok(ipcaRate > 0.045 && ipcaRate < 0.055);

    const projected = fin.ensureAjiCyclesToConcessionEnd(fin.AJI_REFERENCE_BASE_CYCLES, { endCycleYear: 2047 });
    // 29 ciclos (2019/20 a 2047/48) x 2 usinas = 58 registros
    assert.equal(projected.length, 58);

    const ils2031 = projected.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2031-07-01');
    const ils2032 = projected.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2032-07-01');
    const ils2047 = projected.find((c) => c.cod_ceg === ILS_CEG && c.ciclo_inicio === '2047-07-01');
    const jup2047 = projected.find((c) => c.cod_ceg === JUP_CEG && c.ciclo_inicio === '2047-07-01');

    assert.equal(ils2032.status, 'PROJETADO_IPCA');
    assert.equal(ils2032.gag_brl_ano, fin.roundBrl(ils2031.gag_brl_ano * (1 + ipcaRate)));
    assert.ok(ils2047 && jup2047);
    assert.equal(ils2047.status, 'PROJETADO_IPCA');
    assert.equal(jup2047.status, 'PROJETADO_IPCA');
    assert.equal(ils2047.corte_idv, '2046-12-31');

    // findAjiCycleForCutoff projeta automaticamente ciclos até 2047/48 mesmo se a lista base só vai até 2031/32
    const found2046Cut = fin.findAjiCycleForCutoff(fin.AJI_REFERENCE_BASE_CYCLES, ILS_CEG, '2046-12');
    assert.ok(found2046Cut);
    assert.equal(found2046Cut.ciclo_inicio, '2047-07-01');
    assert.equal(found2046Cut.gag_brl_ano, ils2047.gag_brl_ano);

    // getUpdatedAjiCycle retorna ciclo vigente atualizado
    const currentIls = fin.getUpdatedAjiCycle(projected, ILS_CEG, '2026-12-17');
    assert.equal(currentIls.ciclo_inicio, '2026-07-01');
    assert.equal(currentIls.gag_brl_ano, 453967355.49);
  });
});

describe('5. Casos de Borda, Contrafactual AjI de Falhas e Consistência de Exportação v4.0.0', () => {
  test('união técnica de falhas sobrepostas, contrafactual AjI (ILS/JUP vs não elegível) e exportação v4.0.0', async () => {
    const fin = await finEnginePromise;
    const [{ prepareStochasticInput }, { runStochasticSuite }, { summarizeStochasticExport }] = await Promise.all([
      stocInputPromise, stocEnginePromise, exportPromise
    ]);

    // Falhas sobrepostas e atravessando virada de ano (união técnica sem dupla contagem)
    const unionHours = fin.unionOutageHoursByMonth([
      { ug: 1, inicio: '2026-12-31T12:00:00Z', termino: '2027-01-02T00:00:00Z' },
      { ug: 1, inicio: '2026-12-31T18:00:00Z', termino: '2027-01-01T12:00:00Z' }
    ]);
    assert.equal(unionHours.get('2026-12'), 12);
    assert.equal(unionHours.get('2027-01'), 24);

    // Contrafactual sem eventos -> delta = 0
    const noEvents = fin.evaluateOutageCounterfactual({
      plant: { cod_ceg: ILS_CEG, aplica_aji: true },
      events: [],
      monthlySeries: [{ mes: '2026-12', hp: 744, planned: 10, forced: 5 }],
      ajiCycles: fin.AJI_REFERENCE_BASE_CYCLES
    });
    assert.equal(noEvents.horas_uniao_total, 0);
    assert.equal(noEvents.aji_delta_total_brl, 0);
    assert.equal(noEvents.calc_version, '4.0.0-aji');

    // Contrafactual com falha em Ilha Solteira -> ΔID × GAG atualizado negativo
    const withOutage = fin.evaluateOutageCounterfactual({
      plant: { cod_ceg: ILS_CEG, aplica_aji: true },
      events: [{ ug: 1, inicio: '2026-12-10T00:00:00Z', termino: '2026-12-12T00:00:00Z' }],
      monthlySeries: [{ mes: '2026-12', hp: 14880, planned: 100, forced: 50 }],
      ajiCycles: fin.AJI_REFERENCE_BASE_CYCLES
    });
    assert.equal(withOutage.elegivel_aji, true);
    assert.equal(withOutage.horas_uniao_total, 48);
    assert.ok(withOutage.aji_delta_total_brl < 0);
    assert.equal(withOutage.aji_impactos.length, 1);
    assert.equal(withOutage.aji_impactos[0].ciclo_label, '2027/28');

    // Contrafactual para usina não elegível -> elegivel_aji: false, aji_delta_total_brl: null
    const nonEligibleCf = fin.evaluateOutageCounterfactual({
      plant: { cod_ceg: GAR_CEG, aplica_aji: false },
      events: [{ ug: 1, inicio: '2026-12-10T00:00:00Z', termino: '2026-12-11T00:00:00Z' }],
      monthlySeries: [{ mes: '2026-12', hp: 744, planned: 0, forced: 0 }],
      ajiCycles: []
    });
    assert.equal(nonEligibleCf.elegivel_aji, false);
    assert.equal(nonEligibleCf.aji_delta_total_brl, null);

    // Exportação v4.0.0 para Garibaldi -> financeiro === null
    const plant = { cod_ceg: GAR_CEG, usina: 'Garibaldi' };
    const input = prepareStochasticInput({
      data: {
        horas: [{ cod_ceg: GAR_CEG, ug: 1, data: '2026-11-01', HP: 720, HDP: 10 }],
        ugs: [{ cod_ceg: GAR_CEG, ug: 1, potencia_mw: 64 }]
      },
      plant,
      catalog: [],
      horizonEnd: '2027-06'
    });
    const config = {
      cod_ceg: GAR_CEG, aplica_aji: false,
      teif_ref: 0.01591, ip_ref: 0.03707,
      mod_ugs: [], gsu_mode: 'dedicado', gsu_grupos: [], gsu_reserva: true,
      fonte_financeira: 'SQL_SSOT', data_revision: 'SQL:TEST'
    };
    const suite = runStochasticSuite(input, config, undefined, { n: 32, seed: 42 });
    assert.equal(suite.analyses[0].financeiro.meta.elegivel_aji, false);
    const exported = summarizeStochasticExport(suite, config, { hedfReduction: 0, hdpSlip: 1, severeReduction: 0 });
    assert.equal(exported.schema_version, '4.0.0');
    assert.equal(exported.data_revision, 'SQL:TEST');
    assert.equal(exported.data.financeiro, null);
  });
});
