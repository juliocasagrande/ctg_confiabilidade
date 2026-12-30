'use strict';

const { randomUUID } = require('node:crypto');
const { getPool } = require('../config/database');
const { allowedPlantsAnyModule, FID_VIEW_MODULES } = require('../services/authorizationService');
const { readJsonBody, MAX_JSON_BODY_BYTES } = require('./dashboardRequest');
const {
  getFinancialSnapshot,
  upsertOrPromoteAjiCiclo,
  listAuditoriaAlteracoes
} = require('../repositories/fidFinancialRepository');
const {
  AJI_ELIGIBLE_CEGS,
  parseFinancialWorkbookBuffer,
  importFinancialSeedToSql
} = require('../services/fidFinancialImportService');
const { getFidStochasticData } = require('../repositories/fidOnsDataRepository');

const FID_MODULE = 'SIMULADOR_FID';

function assertFinancialAdmin(access) {
  if (!access?.admin) {
    throw Object.assign(
      new Error('Apenas administradores financeiros podem alterar ciclos AjI ou importar planilhas.'),
      { statusCode: 403 }
    );
  }
}

function actorName(request) {
  return request?.auth?.email || request?.auth?.name || String(request?.auth?.id || 'API');
}

async function handleFidFinancialRequest(request, response, url, sendJson, access, application) {
  if (!url.pathname.startsWith('/api/fid-simulator/financial')) return false;

  if (url.pathname === '/api/fid-simulator/financial/snapshot') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Use GET para consultar o snapshot financeiro AjI.' });
      return true;
    }
    const snapshot = await getFinancialSnapshot();
    sendJson(response, 200, snapshot);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/financial/aji-ciclos') {
    if (request.method === 'GET') {
      const codCeg = url.searchParams.get('cod_ceg');
      const snapshot = await getFinancialSnapshot({
        visibleCegs: codCeg ? [codCeg] : null
      });
      sendJson(response, 200, {
        data_revision: snapshot.data_revision,
        fim_concessao_ano: snapshot.fim_concessao_ano,
        ipca_historico_anual: snapshot.ipca_historico_anual,
        items: snapshot.aji_ciclos
      });
      return true;
    }
    if (request.method === 'PUT' || request.method === 'POST' || request.method === 'PATCH') {
      assertFinancialAdmin(access);
      const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      const item = await upsertOrPromoteAjiCiclo(payload, {
        actor: actorName(request),
        motivo: payload?.motivo_alteracao || payload?.ato_versao || null
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido.' });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/financial/auditoria') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'Use GET para consultar a trilha de auditoria.' });
      return true;
    }
    assertFinancialAdmin(access);
    const items = await listAuditoriaAlteracoes({
      tabela: url.searchParams.get('tabela'),
      limit: url.searchParams.get('limit')
    });
    sendJson(response, 200, { items });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/financial/import-xlsx') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A importação em lote aceita apenas POST.' });
      return true;
    }
    assertFinancialAdmin(access);
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    if (!payload?.fileBase64 || typeof payload.fileBase64 !== 'string') {
      sendJson(response, 400, { error: 'Envie fileBase64 com o conteúdo do arquivo .xlsx.' });
      return true;
    }
    const buffer = Buffer.from(payload.fileBase64, 'base64');
    const parsed = await parseFinancialWorkbookBuffer(buffer);
    if (payload.dryRun || !parsed.valid) {
      sendJson(response, parsed.valid ? 200 : 400, {
        dryRun: true,
        valid: parsed.valid,
        hash_carga: parsed.hash_carga,
        summary: parsed.summary,
        errors: parsed.errors,
        warnings: parsed.warnings
      });
      return true;
    }
    const pool = await getPool();
    const result = await importFinancialSeedToSql(pool, parsed, {
      actor: actorName(request),
      motivo: payload.motivo || 'Importação em lote de ciclos AjI via API'
    });
    sendJson(response, 200, { dryRun: false, valid: true, ...result });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/financial/counterfactual') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'O cálculo contrafactual de AjI aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const events = Array.isArray(payload?.events) ? payload.events : [];
    const codCeg = String(payload?.cod_ceg || '').trim();
    if (!codCeg) {
      sendJson(response, 400, { error: 'Informe cod_ceg da usina para avaliação contrafactual do AjI.' });
      return true;
    }
    if (!AJI_ELIGIBLE_CEGS.has(codCeg)) {
      sendJson(response, 400, { error: 'Cálculo financeiro restrito ao AjI (apenas Ilha Solteira e Jupiá).' });
      return true;
    }

    const [stochasticData, snapshot, finEngine] = await Promise.all([
      getFidStochasticData({ allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES) }),
      getFinancialSnapshot({ visibleCegs: [codCeg] }),
      import('../../public/js/fid-financial-engine.mjs')
    ]);

    const plant = stochasticData.usinas.find((u) => u.cod_ceg === codCeg);
    if (!plant) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }

    // Agrega série mensal ONS da usina (hp, planned, forced ponderados pela potência)
    const plantUgs = stochasticData.ugs.filter((u) => u.cod_ceg === codCeg && Number(u.potencia_mw) > 0);
    const meanPower = plantUgs.length
      ? plantUgs.reduce((s, u) => s + Number(u.potencia_mw), 0) / plantUgs.length
      : 1;
    const weights = new Map(plantUgs.map((u) => [Number(u.ug), Number(u.potencia_mw) / meanPower]));
    const byMonth = new Map();
    for (const row of stochasticData.horas) {
      if (row.cod_ceg !== codCeg || !(Number(row.HP) > 0)) continue;
      const mes = String(row.data).slice(0, 7);
      const w = weights.get(Number(row.ug)) ?? 1;
      const bucket = byMonth.get(mes) || { mes, hp: 0, planned: 0, forced: 0 };
      bucket.hp += Number(row.HP || 0) * w;
      bucket.planned += (Number(row.HDP || 0) + Number(row.HEDP || 0)) * w;
      bucket.forced += (Number(row.HDF || 0) + Number(row.HEDF || 0)) * w;
      byMonth.set(mes, bucket);
    }

    const result = finEngine.evaluateOutageCounterfactual({
      plant: { ...plant, cod_ceg: codCeg, aplica_aji: true },
      events,
      monthlySeries: [...byMonth.values()],
      ajiCycles: snapshot.aji_ciclos,
      fator_precisao: payload?.fator_precisao ?? 'FULL',
      data_revision: snapshot.data_revision,
      execution_id: randomUUID()
    });

    sendJson(response, 200, result);
    return true;
  }

  return false;
}

module.exports = {
  handleFidFinancialRequest
};
