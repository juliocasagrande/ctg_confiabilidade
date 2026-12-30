const { can, canAnyModule, assertPermission, assertAnyModulePermission, allowedPlants, allowedPlantsAnyModule, FID_VIEW_MODULES, FID_SAVE_MODULES } = require('../services/authorizationService');
const { getFidSimulatorData, getFidStochasticData, getFidCatalogData, getFidSagerEvents, listScenarios, getScenarioById, getScenarioAccess, createScenario, updateScenario, updateScenarioMetadata, deleteScenario, listShareableUsers, getScenarioShares, updateScenarioShares, revokeScenarioShare, parseScenarioPayload, commitSimulatedEventsToPlanning } = require('../repositories/fidSimulatorRepository');
const fidCollabService = require('../services/fidCollabService');
const { buildFidEventsWorkbookBuffer, buildFidProjectionWorkbookBuffer, buildFidCalendarWorkbookBuffer, parseFidEventsWorkbookBuffer } = require('../services/fidExcelService');
const { handleFidFinancialRequest } = require('./fidFinancialController');

const { readJsonBody, MAX_JSON_BODY_BYTES } = require('./dashboardRequest');

const FID_APP = 'ENGENHARIA';
const FID_MODULE = 'SIMULADOR_FID';

async function handleFidRequest(request, response, url, sendJson, access, application) {
  if (url.pathname.startsWith('/api/fid-simulator/financial')) {
    return handleFidFinancialRequest(request, response, url, sendJson, access, application);
  }
  if (url.pathname === '/api/fid-simulator/data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta do Simulador FID aceita apenas GET.' });
      return true;
    }
    const lazySager = url.searchParams.get('lazySager') === '1';
    const viewPlants = allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES);
    const opts = lazySager
      ? { allowedPlantIds: viewPlants, includeSager: false }
      : { allowedPlantIds: viewPlants };
    const data = await getFidSimulatorData(opts);
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/stochastic-data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta da análise estocástica aceita apenas GET.' });
      return true;
    }
    const data = await getFidStochasticData({
      allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES)
    });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/sager-events') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta de eventos SAGER aceita apenas GET.' });
      return true;
    }
    const data = await getFidSagerEvents({
      allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES),
      plantId: url.searchParams.get('plant')
    });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const ugs = data.ugs.filter((g) => g.cod_ceg === usina.cod_ceg).sort((a, b) => a.ug - b.ug);
    const tipoFiltro = String(payload.tipoFiltro || '').trim().toUpperCase();
    const includeOrigin = Boolean(payload.includeOrigin);
    const buffer = await buildFidEventsWorkbookBuffer({
      usina,
      ugs,
      tiposManutencao: data.tipos_manutencao || [],
      classificacoesOns: data.classificacoes_ons || [],
      tipoFiltro,
      events: Array.isArray(payload.events) ? payload.events : [],
      includeOrigin,
      aplicarExpurgos: payload.aplicarExpurgos !== false,
      subtitle: typeof payload.subtitle === 'string' ? payload.subtitle.slice(0, 220) : ''
    });
    const safePlant = String(usina.usina || usina.sigla || 'Usina')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const safeTipo = tipoFiltro.replace(/[^a-zA-Z0-9]+/g, '_');
    const filename = includeOrigin
      ? `Manutencoes_Completas_${safePlant}.xlsx`
      : (safeTipo ? `Catalogo_${safeTipo}_${safePlant}.xlsx` : `Catalogo_Manutencoes_${safePlant}.xlsx`);
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-projection-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const buffer = await buildFidProjectionWorkbookBuffer({
      usina,
      subtitle: typeof payload.subtitle === 'string' ? payload.subtitle.slice(0, 240) : '',
      rows: Array.isArray(payload.rows) ? payload.rows : []
    });
    const safePlant = String(usina.sigla || usina.usina || 'Usina')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const safeMesBase = String(payload.mes_base || '')
      .trim()
      .replace(/[^0-9-]/g, '')
      .slice(0, 7);
    const filename = safeMesBase
      ? `Projecao_FID_${safePlant}_${safeMesBase}.xlsx`
      : `Projecao_FID_${safePlant}.xlsx`;
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-calendar-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const data = await getFidCatalogData({ allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES) });
    if (!data.usinas.some(({ cod_ceg }) => cod_ceg === payload?.cod_ceg)) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const buffer = await buildFidCalendarWorkbookBuffer({ rows: payload.rows });
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="Realocacoes_Manutencoes_FID.xlsx"',
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/import-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A importação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    if (!payload.fileBase64 || typeof payload.fileBase64 !== 'string') {
      sendJson(response, 400, { error: 'Arquivo Excel (.xlsx) não enviado.' });
      return true;
    }
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const ugs = data.ugs.filter((g) => g.cod_ceg === usina.cod_ceg).sort((a, b) => a.ug - b.ug);
    const buffer = Buffer.from(payload.fileBase64, 'base64');
    const parsed = await parseFidEventsWorkbookBuffer(buffer, {
      ugs,
      classificacoesOns: data.classificacoes_ons || []
    });
    sendJson(response, 200, parsed);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/commit-planning') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A gravação no planejamento aceita apenas POST.' });
      return true;
    }
    assertPermission(access, application, 'GRAVAR_PRODUCAO', null, FID_MODULE);
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const result = await commitSimulatedEventsToPlanning(payload, request.auth, allowedPlants(access, application, 'GRAVAR_PRODUCAO', FID_MODULE));
    sendJson(response, 201, result);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/share-users') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta de usuários para compartilhamento aceita apenas GET.' });
      return true;
    }
    const data = await listShareableUsers({
      authUser: request.auth,
      plantId: url.searchParams.get('plant'),
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE)
    });
    sendJson(response, 200, data);
    return true;
  }

  const scenarioShareUserMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/shares\/(\d+)$/);
  if (scenarioShareUserMatch) {
    if (request.method === 'DELETE') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const item = await revokeScenarioShare(
        scenarioShareUserMatch[1],
        scenarioShareUserMatch[2],
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifySharesChanged?.(scenarioShareUserMatch[1], {
        sharedWith: item.sharedWith,
        revokedUserIds: Array.isArray(item?.revokedUserIds) ? item.revokedUserIds : [Number(scenarioShareUserMatch[2])],
        changedPermissions: item?.changedPermissions || [],
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'A revogação individual de compartilhamento aceita apenas DELETE.' });
    return true;
  }

  const scenarioSharesMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/shares$/);
  if (scenarioSharesMatch) {
    if (request.method === 'GET') {
      const data = await getScenarioShares(scenarioSharesMatch[1], request.auth, allowedPlants(access, application, 'VISUALIZAR', FID_MODULE));
      sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'PUT') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request);
      const item = await updateScenarioShares(
        scenarioSharesMatch[1],
        payload,
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifySharesChanged?.(scenarioSharesMatch[1], {
        sharedWith: item.sharedWith,
        revokedUserIds: item.revokedUserIds,
        changedPermissions: item.changedPermissions,
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'O compartilhamento de cenários aceita apenas GET e PUT.' });
    return true;
  }

  const scenarioCollabMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/collab\/(stream|state|patch)$/);
  if (scenarioCollabMatch) {
    const scenarioIdParam = scenarioCollabMatch[1];
    const collabAction = scenarioCollabMatch[2];
    const viewPlants = allowedPlants(access, application, 'VISUALIZAR', FID_MODULE);
    const hasSaveRbacForPlant = (plantId) => {
      if (typeof can === 'function') {
        return can(access, application, 'SALVAR_CENARIO', plantId, FID_MODULE);
      }
      try {
        assertPermission(access, application, 'SALVAR_CENARIO', plantId, FID_MODULE);
        return true;
      } catch {
        return false;
      }
    };

    if (collabAction === 'stream') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'O stream colaborativo aceita apenas GET.' });
        return true;
      }
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: viewPlants });
      const hasSaveRbac = hasSaveRbacForPlant(scAccess.plantId);
      const room = await fidCollabService.getOrCreateRoom(scenarioIdParam, () => getScenarioById(scenarioIdParam, {
        authUser: request.auth,
        allowedPlantIds: viewPlants
      }), scAccess.version);
      fidCollabService.attachSseClient(room, {
        clientId: url.searchParams.get('clientId'),
        user: request.auth,
        role: scAccess.role || scAccess.permission,
        canEdit: scAccess.canEdit && hasSaveRbac,
        hasSaveRbac,
        request,
        response
      });
      return true;
    }

    if (collabAction === 'state') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A consulta de estado colaborativo aceita apenas GET.' });
        return true;
      }
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: viewPlants });
      const hasSaveRbac = hasSaveRbacForPlant(scAccess.plantId);
      const room = await fidCollabService.getOrCreateRoom(scenarioIdParam, () => getScenarioById(scenarioIdParam, {
        authUser: request.auth,
        allowedPlantIds: viewPlants
      }), scAccess.version);
      const snapshot = fidCollabService.pollRoomState(room, {
        clientId: url.searchParams.get('clientId'),
        user: request.auth,
        role: scAccess.role || scAccess.permission,
        canEdit: scAccess.canEdit && hasSaveRbac,
        hasSaveRbac,
        sinceRev: url.searchParams.get('since'),
        epoch: url.searchParams.get('epoch')
      });
      sendJson(response, 200, snapshot);
      return true;
    }

    if (collabAction === 'patch') {
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'O envio de alterações colaborativas aceita apenas POST.' });
        return true;
      }
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const savePlants = allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE);
      const body = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: savePlants });
      if (!scAccess.canEdit) {
        sendJson(response, 403, { error: 'Você possui acesso apenas de leitura neste cenário.' });
        return true;
      }
      if (body?.draft) parseScenarioPayload(body.draft);
      const result = await fidCollabService.applyClientPatch(scenarioIdParam, {
        clientId: body?.clientId,
        user: request.auth,
        op: body?.op,
        draft: body?.draft,
        revision: body?.revision,
        version: scAccess.version,
        loadScenarioFn: () => getScenarioById(scenarioIdParam, { authUser: request.auth, allowedPlantIds: savePlants })
      });
      sendJson(response, 200, result);
      return true;
    }
  }

  const scenarioMetaMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/metadata$/);
  if (scenarioMetaMatch) {
    if (request.method === 'PUT') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request);
      const item = await updateScenarioMetadata(
        scenarioMetaMatch[1],
        payload,
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifyMetadataUpdated?.(scenarioMetaMatch[1], {
        nome: item.nome,
        descricao: item.descricao,
        alterado_em: item.alterado_em,
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'A edição de nome e descrição do cenário aceita apenas PUT.' });
    return true;
  }

  const scenarioMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios(?:\/(\d+))?$/);
  if (scenarioMatch) {
    if (request.method === 'GET' && !scenarioMatch[1]) {
      const data = await listScenarios({
        authUser: request.auth,
        allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES),
        plantId: url.searchParams.get('plant'),
        includeEvents: url.searchParams.get('includeEvents') === '1'
      });
      sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'GET' && scenarioMatch[1]) {
      const item = await getScenarioById(scenarioMatch[1], {
        authUser: request.auth,
        allowedPlantIds: allowedPlantsAnyModule(access, application, 'VISUALIZAR', FID_VIEW_MODULES)
      });
      sendJson(response, 200, { item });
      return true;
    }
    if (request.method === 'POST' && !scenarioMatch[1]) {
      assertAnyModulePermission(access, application, 'SALVAR_CENARIO', null, FID_SAVE_MODULES);
      const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      if (payload.plantId) assertAnyModulePermission(access, application, 'SALVAR_CENARIO', payload.plantId, FID_SAVE_MODULES);
      const item = await createScenario(payload, request.auth, allowedPlantsAnyModule(access, application, 'SALVAR_CENARIO', FID_SAVE_MODULES));
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && scenarioMatch[1]) {
      assertAnyModulePermission(access, application, 'SALVAR_CENARIO', null, FID_SAVE_MODULES);
      const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      if (payload.plantId) assertAnyModulePermission(access, application, 'SALVAR_CENARIO', payload.plantId, FID_SAVE_MODULES);
      const item = await fidCollabService.saveScenario(scenarioMatch[1], {
        payload,
        by: request.auth,
        persist: (version) => updateScenario(
          scenarioMatch[1],
          { ...payload, version },
          request.auth,
          allowedPlantsAnyModule(access, application, 'SALVAR_CENARIO', FID_SAVE_MODULES)
        )
      });
      sendJson(response, 200, { item });
      return true;
    }
    if (request.method === 'DELETE' && scenarioMatch[1]) {
      assertAnyModulePermission(access, application, 'SALVAR_CENARIO', null, FID_SAVE_MODULES);
      const item = await deleteScenario(scenarioMatch[1], request.auth, allowedPlantsAnyModule(access, application, 'SALVAR_CENARIO', FID_SAVE_MODULES));
      fidCollabService?.notifyDeleted?.(scenarioMatch[1], { by: request.auth });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para cenários simulados.' });
    return true;
  }
  return false;
}

module.exports = { handleFidRequest, FID_APP, FID_MODULE };
