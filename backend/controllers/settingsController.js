const { listRbacStructure, saveRbacEntity } = require('../repositories/rbacSettingsRepository');
const { getUserAccess, saveUserGrant, saveUserAccount } = require('../repositories/userAccessRepository');
const { listAccessGroups, saveAccessGroup } = require('../repositories/accessGroupRepository');
const { listConfiguredUhes, listUheCompanies, getConfiguredUhePhoto, createConfiguredUhe, updateConfiguredUhe, listConfiguredAreas, listAreaUhes, createConfiguredArea, updateConfiguredArea, listConfiguredCompanies, createConfiguredCompany, updateConfiguredCompany } = require('../repositories/settingsRepository');
const { listConfiguredEmployees, listEmployeeCatalogs, getConfiguredEmployeePhoto, createConfiguredEmployee, updateConfiguredEmployee } = require('../repositories/employeeSettingsRepository');
const { listAssetCatalogs, listAssetTreeLevel, getConfiguredAsset, searchAssetParentOptions, createConfiguredAsset, updateConfiguredAsset } = require('../repositories/assetSettingsRepository');
const { getSyncStatus, triggerSync, getOnsDataset } = require('../services/onsSyncService');
const { getSqlOnsSyncSummary } = require('../repositories/onsSyncRepository');
const { getMppConfiguration, saveMppUheConfig, resetMppUheConfig, saveMppUgFactors } = require('../repositories/mppSchedulerRepository');
const { invalidateMppConfigCache } = require('../services/ugRealtimeService');
const { catalogCache } = require('../services/readCache');

const { readJsonBody, MAX_JSON_BODY_BYTES } = require('./dashboardRequest');

function sendSettingsError(response, sendJson, error, entity = 'UHE') {
  if ([2601, 2627].includes(error.number)) {
    sendJson(response, 409, { error: `Já existe um cadastro de ${entity} com esse código ou outra chave exclusiva.` });
    return;
  }
  if (error.number === 547) {
    sendJson(response, 400, { error: 'O cadastro possui uma referência inválida.' });
    return;
  }
  const statusCode = error.statusCode || 500;
  sendJson(response, statusCode, {
    error: statusCode < 500 ? error.message : `Não foi possível salvar a configuração de ${entity}.`
  });
}

/** Atende a listagem, inclusão e edição da configuração de UHEs. */
async function handleSettingsRequest(request, response, url, sendJson) {
  if (/^\/api\/settings\/mpp-config(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem alterar os parâmetros de MPP.' });
      return true;
    }
    try {
      if (url.pathname === '/api/settings/mpp-config' && request.method === 'GET') {
        sendJson(response, 200, await getMppConfiguration());
        return true;
      }
      if (url.pathname === '/api/settings/mpp-config/ugs' && request.method === 'PUT') {
        const body = await readJsonBody(request);
        const saved = await saveMppUgFactors(body.items, request.auth);
        if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
        sendJson(response, 200, saved);
        return true;
      }
      const uheCfgMatch = url.pathname.match(/^\/api\/settings\/mpp-config\/uhe\/(\d+)$/);
      if (uheCfgMatch) {
        if (request.method === 'PUT') {
          const body = await readJsonBody(request);
          const saved = await saveMppUheConfig(uheCfgMatch[1], body, request.auth);
          if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
          sendJson(response, 200, saved);
          return true;
        }
        if (request.method === 'DELETE') {
          const saved = await resetMppUheConfig(uheCfgMatch[1]);
          if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
          sendJson(response, 200, saved);
          return true;
        }
      }
      sendJson(response, 405, { error: 'Método não permitido para parâmetros MPP.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'parâmetros MPP');
      return true;
    }
  }
  if (url.pathname === '/api/settings/ons-sync') {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem gerenciar a sincronização ONS.' });
      return true;
    }
    try {
      if (request.method === 'GET') {
        const status = getSyncStatus();
        const [datasetInfo, sqlSummary] = await Promise.all([
          getOnsDataset().then((ds) => ({
            mes_base: ds.mes_base,
            gerado_utc: ds.gerado_utc,
            conciliacao_resumo: ds.conciliacao_resumo,
            usinas: ds.usinas.length,
            sin_usinas: ds.sin_usinas.length
          })).catch((err) => {
            console.error('Falha ao carregar dataset ONS:', err.message);
            return { error: 'Não foi possível carregar o snapshot ONS local.' };
          }),
          getSqlOnsSyncSummary()
        ]);
        sendJson(response, 200, { status, dataset: datasetInfo, sqlSummary });
        return true;
      }
      if (request.method === 'POST') {
        const body = await readJsonBody(request);
        const status = triggerSync({
          action: body.action || 'atualizar_ons',
          yearStart: body.yearStart || 2020,
          yearEnd: body.yearEnd || new Date().getFullYear(),
          replaceParameters: Boolean(body.replaceParameters)
        });
        sendJson(response, 202, { status });
        return true;
      }
      sendJson(response, 405, { error: 'A sincronização ONS aceita apenas GET e POST.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'sincronização ONS');
      return true;
    }
  }
  if (/^\/api\/settings\/user-access(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) { sendJson(response, 403, { error: 'Somente administradores podem configurar acessos.' }); return true; }
    try {
      const accountMatch = url.pathname.match(/^\/api\/settings\/user-access\/(\d+)\/account$/);
      if (accountMatch) {
        if (!['POST', 'PUT'].includes(request.method)) sendJson(response, 405, { error: 'Método não permitido.' });
        else sendJson(response, request.method === 'POST' ? 201 : 200, {
          item: await saveUserAccount(accountMatch[1], await readJsonBody(request), request.auth.id, request.method === 'POST')
        });
        return true;
      }
      const match = url.pathname.match(/^\/api\/settings\/user-access\/(\d+)(?:\/grants(?:\/(\d+))?)?$/);
      if (!match) { sendJson(response, 404, { error: 'Rota inexistente.' }); return true; }
      const isGrant = url.pathname.includes('/grants');
      if (!isGrant && request.method === 'GET') sendJson(response, 200, await getUserAccess(match[1]));
      else if (isGrant && request.method === (match[2] ? 'PUT' : 'POST')) {
        sendJson(response, match[2] ? 200 : 201, { item: await saveUserGrant(match[1], match[2] || null, await readJsonBody(request), request.auth.id) });
      } else sendJson(response, 405, { error: 'Método não permitido.' });
    } catch (error) { sendSettingsError(response, sendJson, error, 'acesso do usuário'); }
    return true;
  }
  if (/^\/api\/settings\/access-groups(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem configurar grupos de usuários.' });
      return true;
    }
    try {
      const match = url.pathname.match(/^\/api\/settings\/access-groups(?:\/(\d+))?$/);
      if (!match) sendJson(response, 404, { error: 'Rota inexistente.' });
      else if (!match[1] && request.method === 'GET') sendJson(response, 200, await listAccessGroups());
      else if (request.method === (match[1] ? 'PUT' : 'POST')) {
        const item = await saveAccessGroup(match[1] || null, await readJsonBody(request), request.auth.id);
        sendJson(response, match[1] ? 200 : 201, { item });
      } else sendJson(response, 405, { error: 'Método não permitido.' });
    } catch (error) {
      if (error.statusCode === 503) sendJson(response, 503, { error: error.message });
      else sendSettingsError(response, sendJson, error, 'grupo de usuários');
    }
    return true;
  }
  if (/^\/api\/settings\/rbac(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem configurar a estrutura de acesso.' });
      return true;
    }
    try {
      if (url.pathname === '/api/settings/rbac' && request.method === 'GET') {
        sendJson(response, 200, await listRbacStructure());
      } else {
        const match = url.pathname.match(/^\/api\/settings\/rbac\/(applications|modules|permissions|roles)(?:\/(\d+))?$/);
        if (!match) { sendJson(response, 404, { error: 'Cadastro não encontrado.' }); return true; }
        if (request.method !== (match[2] ? 'PUT' : 'POST')) {
          sendJson(response, 405, { error: 'Método não permitido.' }); return true;
        }
        const item = await saveRbacEntity(match[1], match[2] || null, await readJsonBody(request), request.auth.id);
        sendJson(response, match[2] ? 200 : 201, { item });
      }
    } catch (error) { sendSettingsError(response, sendJson, error, 'estrutura RBAC'); }
    return true;
  }
  if (url.pathname === '/api/settings/ativos/catalogos') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Os catálogos de ativos aceitam apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await listAssetCatalogs());
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  if (url.pathname === '/api/settings/ativos/arvore') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A árvore de ativos aceita apenas consulta GET.' });
        return true;
      }
      const items = await listAssetTreeLevel(url.searchParams.get('uheId'), url.searchParams.get('parentId'));
      sendJson(response, 200, { items, total: items.length });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  if (url.pathname === '/api/settings/ativos/opcoes-pais') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A busca de pais aceita apenas consulta GET.' });
        return true;
      }
      const items = await searchAssetParentOptions({
        uheId: url.searchParams.get('uheId'),
        search: url.searchParams.get('search'),
        excludeId: url.searchParams.get('excludeId')
      });
      sendJson(response, 200, { items, total: items.length });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  const assetMatch = url.pathname.match(/^\/api\/settings\/ativos(?:\/(\d+))?$/);
  if (assetMatch) {
    try {
      if (request.method === 'GET' && assetMatch[1]) {
        sendJson(response, 200, { item: await getConfiguredAsset(assetMatch[1]) });
        return true;
      }
      if (request.method === 'POST' && !assetMatch[1]) {
        const item = await createConfiguredAsset(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && assetMatch[1]) {
        const item = await updateConfiguredAsset(assetMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de ativos.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  const areaMatch = url.pathname.match(/^\/api\/settings\/areas(?:\/(\d+))?$/);
  if (areaMatch) {
    try {
      if (request.method === 'GET' && !areaMatch[1]) {
        const [items, uhes] = await Promise.all([listConfiguredAreas(), listAreaUhes()]);
        sendJson(response, 200, { items, uhes, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !areaMatch[1]) {
        const item = await createConfiguredArea(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && areaMatch[1]) {
        const item = await updateConfiguredArea(areaMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de áreas.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'área');
      return true;
    }
  }

  const companyMatch = url.pathname.match(/^\/api\/settings\/empresas(?:\/(\d+))?$/);
  if (companyMatch) {
    try {
      if (request.method === 'GET' && !companyMatch[1]) {
        const items = await listConfiguredCompanies();
        sendJson(response, 200, { items, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !companyMatch[1]) {
        const item = await createConfiguredCompany(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && companyMatch[1]) {
        const item = await updateConfiguredCompany(companyMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de empresas.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'empresa');
      return true;
    }
  }

  const employeePhotoMatch = url.pathname.match(/^\/api\/settings\/funcionarios\/(\d+)\/photo$/);
  if (employeePhotoMatch) {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A foto aceita apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await getConfiguredEmployeePhoto(employeePhotoMatch[1]));
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'funcionário');
      return true;
    }
  }

  const employeeMatch = url.pathname.match(/^\/api\/settings\/funcionarios(?:\/(\d+))?$/);
  if (employeeMatch) {
    try {
      if (request.method === 'GET' && !employeeMatch[1]) {
        const includeInactive = ['1', 'true'].includes(String(url.searchParams.get('includeInactive')).toLowerCase());
        const [items, catalogs] = await Promise.all([
          listConfiguredEmployees(includeInactive),
          listEmployeeCatalogs()
        ]);
        sendJson(response, 200, { items, ...catalogs, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !employeeMatch[1]) {
        const item = await createConfiguredEmployee(await readJsonBody(request, MAX_JSON_BODY_BYTES));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && employeeMatch[1]) {
        const item = await updateConfiguredEmployee(employeeMatch[1], await readJsonBody(request, MAX_JSON_BODY_BYTES));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de funcionários.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'funcionário');
      return true;
    }
  }

  const photoMatch = url.pathname.match(/^\/api\/settings\/uhes\/(\d+)\/photo$/);
  if (photoMatch) {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A foto aceita apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await getConfiguredUhePhoto(photoMatch[1]));
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error);
      return true;
    }
  }

  const uheMatch = url.pathname.match(/^\/api\/settings\/uhes(?:\/(\d+))?$/);
  if (!uheMatch) return false;

  try {
    if (request.method === 'GET' && !uheMatch[1]) {
      const [items, companies] = await Promise.all([listConfiguredUhes(), listUheCompanies()]);
      sendJson(response, 200, { items, companies, total: items.length });
      return true;
    }
    if (request.method === 'POST' && !uheMatch[1]) {
      const item = await createConfiguredUhe(await readJsonBody(request, MAX_JSON_BODY_BYTES));
      if (catalogCache) catalogCache.clear();
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && uheMatch[1]) {
      const item = await updateConfiguredUhe(uheMatch[1], await readJsonBody(request, MAX_JSON_BODY_BYTES));
      if (catalogCache) catalogCache.clear();
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para configuração de UHEs.' });
    return true;
  } catch (error) {
    sendSettingsError(response, sendJson, error);
    return true;
  }
}

/** Valida a data final opcional usada como referência dos indicadores YTD. */

module.exports = { handleSettingsRequest };
